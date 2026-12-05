import { gridBackgroundPosition, gridMoveDelta, gridResizeDelta, selectionGridOrigin, snapToGrid } from '../../core/canvasGrid';
import { useCanvasPreferencesStore } from './canvasPreferencesStore';
import { connectionAnchorAt, connectionPoints, connectionIntersectsRect, translatedSelection } from '../../core/connectionGeometry';
import { applyCanvasTransform, transformGhosts, type CanvasTransformPreview } from '../../core/canvasTransform';
import { adjustedShape, shapeAdjustmentHandles } from '../../core/shapeGeometry';
import { loadPeaks, clearWaveformCache } from '../media/waveformCache';
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { CanvasExportContext } from './exportReadiness';
import { copyCanvasSelection } from '../../core/canvasClipboard';
import { Stage, Layer, Rect, Text, Line, Group, Image as KonvaImage, Circle, Path, RegularPolygon, Shape } from 'react-konva';
import type Konva from 'konva';
import { ObjectAppearance } from './ObjectAppearance';
import { CanvasTextEditor } from './CanvasTextEditor';
import { CanvasObjectMenu, type CanvasMenuTarget } from './CanvasObjectMenu';
import { copyCanvasGraphic } from './canvasExport';
import { withExportScene } from './canvasExportScene';
import { StackCountButton } from './StackCountButton';
import { ImageStackViewer } from './ImageStackViewer';
import { canvasTextLayout, isTextObject } from './canvasTextLayout';
import type { RichTextDocument } from '../../core/richText';
import { resizeFromCorner, styleOf } from '../../core/appearance';
import { CANVAS_TEXT_WIDTH, emptyCanvasText, isCanvasTextEmpty } from '../../core/canvasText';
import { useInteractionStore } from './interactionStore';
import { Editor } from '../../core/editor';
import { buildAnchorIndex, DEFAULT_CONNECTION_PORTS, shapeKinds, mediaWidth, resolveAnchor, type Anchor, type CanvasObject, type ConnectionStyle, type ProjectDocument } from '../../core/document';
import { noteText, type Note } from '../../core/note';
import { usePlaybackStore } from '../media/playbackStore';
import { trackTicks } from '../../core/ticks';
import { mediaSource } from '../media/mediaSource';
import { useCanvasImage } from '../media/useCanvasImage';
import { imagePreviewEdge } from '../../core/imageResolution';
import { useLanguage } from '../shared/language';
import { useTheme } from '../theme/themeStore';
import { colorToHex, colorToRgba } from '../../core/theme';
import { canvasDisplayObject, canvasInk } from '../../core/canvasColors';
import { resampleColumns, type WaveformPeaks } from '../../core/waveform';
import type { MediaAnalysis } from '../../core/mediaAnalysis';

export type Tool = 'select' | 'text' | typeof import('../../core/document').shapeKinds[number] | 'arrow' | 'brush';
type Point = { x: number; y: number };
type Gesture =
  | { kind: 'pan'; start: Point; camera: Point; latest: Point; cullCenter: Point; frame: number | null }
  | { kind: 'marquee'; start: Point }
  | { kind: 'text'; start: Point; existing?: string }
  | { kind: 'shape'; shape: typeof shapeKinds[number]; start: Point }
  | { kind: 'brush'; points: Point[] }
  | { kind: 'scrub'; mediaId: string; lastPreviewAt: number; node: Konva.Node | null }
  | { kind: 'scale-time'; mediaId: string; x: number; inUs: number; outUs: number; node: Konva.Node | null }
  | { kind: 'trim'; mediaId: string; side: 'in' | 'out'; x: number; inUs: number; outUs: number; pixelsPerSecond: number; durationUs: number; node: Konva.Node | null }
  | { kind: 'move'; start: Point; origin: Point; ids: string[]; connections: string[] }
  | { kind: 'resize'; start: Point; object: CanvasObject; corner: 'nw' | 'ne' | 'sw' | 'se' }
  | { kind: 'shape-adjust'; object: CanvasObject; handle: string }
  | { kind: 'endpoint'; id: string; side: 'from' | 'to'; start: Point }
  | { kind: 'waypoint'; id: string; index: number }
  | { kind: 'crop'; start: Point; object: Extract<CanvasObject, { kind: 'image' }>; crop: { x: number; y: number; width: number; height: number }; corner?: 'nw' | 'ne' | 'sw' | 'se' }
  | { kind: 'arrow'; start: Point; sourceId: string | null; markerId: string | null; pointId?: string; anchor?: Anchor };

function ImageContent({ path, width, height, scale = 1, x = 0, y = 0, host = 'asset', crop, normalizedCrop = false, tint }: { path: string; width: number; height: number; scale?: number; x?: number; y?: number; host?: 'asset' | 'cache'; normalizedCrop?: boolean; tint?: string; crop?: { x: number; y: number; width: number; height: number } }) {
  const exporting = useContext(CanvasExportContext);
  const edge = !exporting && host === 'asset' ? imagePreviewEdge(width, height, scale, window.devicePixelRatio, normalizedCrop ? crop : undefined) : undefined;
  const image = useCanvasImage(mediaSource(path, host, edge));
  const rendered = useMemo(() => {
    if (!image || !tint) return image;
    // 源 PNG 只有波形区域有 alpha，source-in 用当前轨道颜色重绘该区域。
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    if (!context) return image;
    context.drawImage(image, 0, 0);
    context.globalCompositeOperation = 'source-in';
    context.fillStyle = tint;
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas;
  }, [image, tint]);
  return rendered ? <KonvaImage image={rendered} originalMediaSource={host === 'asset' ? mediaSource(path) : undefined} x={x} y={y} width={width} height={height} crop={crop && normalizedCrop ? { x: crop.x * image!.width, y: crop.y * image!.height, width: crop.width * image!.width, height: crop.height * image!.height } : crop} /> : <Rect x={x} y={y} width={width} height={height} fill="#f1f5f9" />;
}


function WaveformView({ path, color, x, y, width, height, inUs, outUs, scale }: {
  path: string; color: string; x: number; y: number; width: number; height: number; inUs: number; outUs: number; scale: number;
}) {
  // 峰值重采样到屏幕像素列，单条 Shape 绘制 1px 垂直峰值线；改裁剪、缩放与颜色都不拉伸图片。
  const [columns, setColumns] = useState<{ min: number; max: number }[] | null>(null);
  const exporting = useContext(CanvasExportContext);
  useEffect(() => {
    let cancelled = false;
    setColumns(null);
    const pixelWidth = Math.max(1, Math.floor(width * scale * window.devicePixelRatio));
    const display = (peaks: WaveformPeaks | null) => {
      if (cancelled) return;
      setColumns(peaks ? resampleColumns(peaks, inUs, outUs, pixelWidth) : []);
    };
    if (exporting) exporting.track(loadPeaks(path), display);
    else void loadPeaks(path).then(display);
    return () => { cancelled = true; };
  }, [path, inUs, outUs, width, scale, exporting]);
  if (!columns || !columns.length) return null;
  return <Shape x={x} y={y} width={width} height={height} fill="transparent" stroke="transparent" listening={false} sceneFunc={context => {
    const ctx = context._context;
    ctx.strokeStyle = color;
    ctx.lineWidth = width / columns.length;
    ctx.beginPath();
    const center = height / 2;
    const half = height / 2;
    for (let index = 0; index < columns.length; index++) {
      const column = columns[index];
      const top = center - (column.max / 32768) * half;
      const bottom = center - (column.min / 32768) * half;
      ctx.moveTo((index + 0.5) * width / columns.length, top);
      ctx.lineTo((index + 0.5) * width / columns.length, bottom);
    }
    ctx.stroke();
  }} />;
}

function ObjectViewContent({ object: sourceObject, hideText = false, scale, assetPath, assetName, assetKind, assets, analysis, markers, playheadUs, selected, trimMode, tool, note, onSelect, onSeek, onOpenStack }: {
  object: CanvasObject; hideText?: boolean; scale: number; assetPath?: string; assetName?: string; assetKind?: string; analysis?: MediaAnalysis; markers: ProjectDocument['markers']; playheadUs?: number; selected: boolean; tool: Tool;
  trimMode: boolean; note?: Note;
  assets?: ProjectDocument['assets']; onOpenStack?(id: string): void;
  onSelect(additive: boolean): void; onSeek(timeUs: number, play: boolean): void;
}) {
  const { t } = useLanguage();
  const { tokens } = useTheme();
  const object = useMemo(() => canvasDisplayObject(sourceObject, tokens), [sourceObject, tokens]);
  const accent = colorToHex(tokens.primary);
  const fg = colorToHex(tokens.foreground);
  const selectionFill = colorToHex(tokens.selection);
  const borderColor = colorToHex(tokens.border);
  const mutedFg = colorToHex(tokens.mutedForeground);
  const trackColor = object.kind === 'media' && object.color ? colorToHex(object.color) : accent;
  const selectedMarker = useInteractionStore(state => state.selectedMarker);
  const setSelectedMarker = useInteractionStore(state => state.setSelectedMarker);
  const width = object.kind === 'media' ? mediaWidth(object) : object.width;
  const ticks = object.kind === 'media' ? trackTicks(object.inUs, object.outUs, object.pixelsPerSecond) : [];
  const [hoverX, setHoverX] = useState<number | null>(null);
  const seek = (play: boolean, localX: number) => {
    if (object.kind === 'media') onSeek(Math.round(Math.max(object.inUs, Math.min(object.outUs, object.inUs + localX / object.pixelsPerSecond * 1_000_000))), play);
  };
  return <Group name={`object:${object.id}`} x={object.x + width / 2} y={object.y + object.height / 2} offsetX={width / 2} offsetY={object.height / 2} rotation={object.rotation ?? 0} opacity={styleOf(object).opacity}
    onMouseMove={event => { if (object.kind === 'media' && tool === 'select') { const point = event.currentTarget.getRelativePointerPosition(); setHoverX(point && point.y >= 25 ? Math.max(0, Math.min(width, point.x)) : null); } }}
    onMouseLeave={() => setHoverX(null)}
    onClick={event => { if (event.evt.button !== 0 || tool !== 'select' || (event.target.name().endsWith('-handle') && event.target.name() !== 'media-drag-handle')) return; onSelect(event.evt.ctrlKey || event.evt.shiftKey); seek(false, event.currentTarget.getRelativePointerPosition()?.x ?? 0); }}
    onDblClick={event => { if (tool === 'select') seek(true, event.currentTarget.getRelativePointerPosition()?.x ?? 0); }}
    onTap={() => { if (tool === 'select') onSelect(false); }}>
    {object.kind !== 'media' && object.kind !== 'image' && object.kind !== 'imageStack' && object.kind !== 'note' && <ObjectAppearance object={object} hideText={hideText} scale={scale} />}
    {object.kind === 'imageStack' && <>
      {/* 后两张使用真实图片，轻微错位表达收起状态；封面与计数共用整组命中区域。 */}
      {object.images.slice(0, 3).map((image, index) => ({ image, index })).reverse().map(({ image, index }) => {
        const asset = assets?.find(item => item.id === image.assetId);
        return <Group key={image.id} x={index * 7} y={-index * 7} rotation={index * 2}>
          <Rect width={width} height={object.height} fill={colorToHex(tokens.card)} stroke={borderColor} cornerRadius={5} shadowColor="#0003" shadowBlur={index ? 5 : 9} />
          {asset && <ImageContent path={asset.path} scale={scale} width={width} height={object.height} crop={image.crop} normalizedCrop />}
          <Rect width={width} height={object.height} stroke={styleOf(object).strokeEnabled ? sourceObject.style ? styleOf(object).stroke : borderColor : undefined} strokeWidth={styleOf(object).strokeWidth} cornerRadius={5} />
        </Group>;
      })}
      <StackCountButton count={object.images.length} width={width} height={object.height} onOpen={() => { onSelect(false); onOpenStack?.(object.id); }}/>
    </>}
    {object.kind === 'note' && note ? <>
      <Rect width={width} height={object.height} fill={colorToHex(tokens.card)} stroke={accent} strokeWidth={1} cornerRadius={6} shadowColor="#00000026" shadowBlur={6} shadowOffsetY={2} />
      <Text x={12} y={10} width={Math.max(20, width - 24)} ellipsis text={note.name || t('未命名笔记', 'Untitled note')} fontSize={14} fontStyle="bold" fill={fg} />
      <Text x={12} y={32} width={Math.max(20, width - 24)} height={Math.max(8, object.height - 52)} text={note ? noteText(note).slice(0, 80) : ''} fontSize={12} fill={mutedFg} />
      <Text x={12} y={object.height - 20} text={t('双击打开笔记', 'Double-click to open')} fontSize={10} fill={accent} listening={false} />
    </> : null}
    {object.kind === 'media' ? <>
      <Rect width={width} height={object.height} fill={selected ? selectionFill : colorToRgba(trackColor, 0.14)} stroke={styleOf(object).strokeEnabled ? trackColor : undefined} strokeWidth={styleOf(object).strokeWidth} dash={styleOf(object).dash === 'solid' ? [] : [6, 4]} cornerRadius={8}/>
      {assetKind === 'audio' && analysis?.waveform && <WaveformView scale={scale} path={analysis.waveform.path} color={trackColor} x={8} y={27} width={Math.max(1, width - 16)} height={42} inUs={object.inUs} outUs={object.outUs} />}
      {assetKind === 'video' && <Group clipX={0} clipY={24} clipWidth={width} clipHeight={50}>{analysis?.frames?.map(frame => <ImageContent key={frame.path} host="cache" path={frame.path} x={(frame.timeUs - object.inUs) / 1_000_000 * object.pixelsPerSecond} y={24} width={Math.min(120, width / Math.max(1, analysis.frames!.length))} height={50} />)}</Group>}
      <Text x={12} y={8} width={Math.max(80, width - 20)} ellipsis text={analysis?.error ? t('处理失败，见右侧任务', 'Processing failed; see tasks') : `${assetKind === 'audio' ? '♪' : '▶'} ${assetName ?? t('缺失素材', 'Missing asset')}${analysis?.processing ? ` · ${t('处理中', 'Processing')} ${analysis.progress ?? 0}%` : ''}`} fontSize={13} fill={fg} />
      {markers.filter(marker => marker.timeUs >= object.inUs && marker.timeUs <= object.outUs).map(marker => { const x = (marker.timeUs - object.inUs) / 1_000_000 * object.pixelsPerSecond; return <Group key={marker.id} name={`marker:${marker.id}`} x={x}
        onClick={event => { event.cancelBubble = true; if (selected && event.evt.button === 0) { setSelectedMarker(marker.id); onSeek(marker.timeUs, false); } }}
        onDblClick={event => { event.cancelBubble = true; if (selected) onSeek(marker.timeUs, true); }}>
        <Line points={[0, 24, 0, object.height - 20]} stroke="#e08a27" strokeWidth={selectedMarker === marker.id && selected ? 4 : 2}/><Circle y={24} radius={selectedMarker === marker.id && selected ? 9 : 7} fill={selectedMarker === marker.id && selected ? accent : '#e08a27'} stroke="#fff" strokeWidth={selectedMarker === marker.id && selected ? 3 : 2}/>
        {selected && selectedMarker === marker.id && <><Circle name={`note:${marker.id}`} y={-16} radius={8} fill={accent}/><Text x={12} y={-22} text="拖出笔记" fontSize={11} fill={accent} listening={false}/></>}
      </Group>; })}
      {!(selected && selectedMarker) && playheadUs !== undefined && playheadUs >= object.inUs && playheadUs <= object.outUs && <>
        <Line points={[(playheadUs - object.inUs) / 1_000_000 * object.pixelsPerSecond, 0, (playheadUs - object.inUs) / 1_000_000 * object.pixelsPerSecond, object.height]} stroke="#e44352" strokeWidth={2} listening={false} />
        <Circle name="playhead-handle" x={(playheadUs - object.inUs) / 1_000_000 * object.pixelsPerSecond} y={35} radius={9} fill="#e44352" stroke="#fff" strokeWidth={2} />
      </>}
      {hoverX !== null && selected && tool === 'select' && <><Line points={[hoverX, 35, hoverX, object.height - 20]} stroke={accent} dash={[3, 3]} listening={false} /><Circle listening={false} x={hoverX} y={35} radius={7} fill={accent} stroke="#fff" strokeWidth={2} /><Text x={Math.min(hoverX + 9, width - 48)} y={38} text={`${(object.inUs / 1e6 + hoverX / object.pixelsPerSecond).toFixed(1)}s`} fontSize={10} fill={accent} listening={false} /></>}
      <Line points={[12, object.height - 20, width - 12, object.height - 20]} stroke={borderColor}/>
      {ticks.length ? ticks.map(tick => <Group key={tick.timeUs} x={tick.x} listening={false}>
        <Line points={[0, object.height - 20, 0, object.height - 13]} stroke={mutedFg} strokeWidth={1} />
        <Text x={Math.max(2 - tick.x, Math.min(2, width - tick.x - 44))} y={object.height - 12} text={tick.label} fontSize={10} fill={mutedFg} />
      </Group>) : <Text x={12} y={object.height - 17} text={`${(object.inUs / 1e6).toFixed(1)}s — ${(object.outUs / 1e6).toFixed(1)}s`} fontSize={11} fill={mutedFg} listening={false} />}
      {markers.some(marker => marker.timeUs < object.inUs || marker.timeUs > object.outUs) && <Text x={Math.max(10, width - 105)} y={8} text={`${t('区间外', 'Outside range')} ${markers.filter(marker => marker.timeUs < object.inUs || marker.timeUs > object.outUs).length} ${t('个标记', 'markers')}`} fontSize={11} fill="#a65c15" />}
      {tool === 'arrow' && <Circle x={width / 2} y={0} radius={6} fill={accent} />}
      {selected && tool === 'select' && (trimMode ? <>
        <Rect name="trim-in-handle" x={-6} y={23} width={12} height={50} fill="#e08a27" cornerRadius={4} />
        <Rect name="trim-out-handle" x={width - 6} y={23} width={12} height={50} fill="#e08a27" cornerRadius={4} />
      </> : <>
        <Text name="editor-decoration" x={Math.max(0, width - 105)} y={object.height + 9} text={t('显示长度', 'Display length')} fontSize={11} fill={accent} listening={false} />
        <Rect name="scale-time-handle" x={width - 40} y={object.height + 5} width={40} height={22} fill={accent} opacity={0.58} cornerRadius={5} />
      </>)}
      {tool === 'select' && <Rect name="media-drag-handle" x={0} y={0} width={width} height={23} fill="#fff" opacity={0.001} />}
    </> : null}
    {object.kind === 'image' ? <>{assetPath ? <ImageContent path={assetPath} scale={scale} width={width} height={object.height} crop={object.crop} normalizedCrop /> : <Rect width={width} height={object.height} fill="#f1f5f9" />}<Rect width={width} height={object.height} stroke={styleOf(object).strokeEnabled ? styleOf(object).stroke : undefined} strokeWidth={styleOf(object).strokeWidth} dash={styleOf(object).dash === 'solid' ? [] : [6, 4]}/>{selected && !object.locked && tool === 'select' && object.crop && (() => { const crop = object.crop; const left = crop.x * width, top = crop.y * object.height; return <><Rect name="crop-move-handle" x={left} y={top} width={crop.width * width} height={crop.height * object.height} stroke="#e08a27" dash={[5, 3]} strokeWidth={2} fill="rgba(224,138,39,.08)" /><Text name="editor-decoration" x={4} y={4} text={t('拖动裁剪框或边角调整', 'Drag crop or corners')} fontSize={10} fill="#a65c15" listening={false} /></>; })()}</> : null}
    {(selected || tool === 'arrow') && object.connectionPoints?.map(point => <Circle key={point.id} name={`connection-point:${point.id} editor-decoration`} x={point.x * width} y={point.y * object.height} radius={4 / scale} fill={accent} stroke={colorToHex(tokens.card)} strokeWidth={1 / scale} hitStrokeWidth={10 / scale}/>) }
  </Group>;
}

// 非变化对象跳过 React/Konva 子树重建；事件委托读取最新选区，避免 memo 留下过期闭包。
const MemoObjectView = memo(ObjectViewContent);
function ObjectView(props: Parameters<typeof ObjectViewContent>[0]) {
  const latest = useRef(props); latest.current = props;
  const onSelect = useCallback((additive: boolean) => latest.current.onSelect(additive), []);
  const onSeek = useCallback((timeUs: number, play: boolean) => latest.current.onSeek(timeUs, play), []);
  return <MemoObjectView {...props} onSelect={onSelect} onSeek={onSeek}/>;
}
const noMarkers: ProjectDocument['markers'] = [];

/** 选区独立于素材透明度及叠放顺序，轮廓和手柄始终保持固定屏幕尺寸。 */
function SelectionOutline({ object, scale, accent, surface, resizable }: { object: CanvasObject; scale: number; accent: string; surface: string; resizable: boolean }) {
  const width = object.kind === 'media' ? mediaWidth(object) : object.width, height = object.height;
  // 深色主题的品牌色也可能偏暗，手柄与虚线需和底描保持足够对比度。
  const selectionColor = canvasInk(accent, [surface]);
  const corners = [{ x: 0, y: 0, name: 'nw' }, { x: width, y: 0, name: 'ne' }, { x: 0, y: height, name: 'sw' }, { x: width, y: height, name: 'se' }];
  return <Group name={`object:${object.id} editor-decoration`} x={object.x + width / 2} y={object.y + height / 2} offsetX={width / 2} offsetY={height / 2} rotation={object.rotation ?? 0}>
    <Rect width={width} height={height} stroke={surface} strokeWidth={3 / scale} dash={[6 / scale, 4 / scale]} listening={false} />
    <Rect width={width} height={height} stroke={selectionColor} strokeWidth={1.5 / scale} dash={[6 / scale, 4 / scale]} listening={false} />
    {corners.map(({ x, y, name }) => <Rect key={name} name={`resize-${name} editor-decoration`} x={x - 4 / scale} y={y - 4 / scale} width={8 / scale} height={8 / scale} fill={surface} stroke={selectionColor} strokeWidth={1.5 / scale} hitStrokeWidth={8 / scale}
      listening={resizable && !object.locked && object.kind !== 'media'} onMouseEnter={event => { event.target.getStage()!.container().style.cursor = `${name}-resize`; }} onMouseLeave={event => { event.target.getStage()!.container().style.cursor = ''; }}/>) }
  </Group>;
}

function objectIdFromNode(node: Konva.Node): string | null {
  let current: Konva.Node | null = node;
  while (current) {
    const name = current.name();
    if (name.startsWith('object:')) return name.split(' ')[0].slice(7);
    current = current.getParent();
  }
  return null;
}

function connectionIdFromNode(node: Konva.Node): string | null {
  let current: Konva.Node | null = node;
  while (current) {
    const name = current.name();
    if (name.startsWith('connection:')) return name.slice(11);
    current = current.getParent();
  }
  return null;
}

function worldPoint(stage: Konva.Stage): Point | null {
  const point = stage.getPointerPosition();
  return point ? { x: (point.x - stage.x()) / stage.scaleX(), y: (point.y - stage.y()) / stage.scaleY() } : null;
}

const dashPattern = (dash: ConnectionStyle['dash']): number[] => dash === 'dashed' ? [8, 5] : dash === 'dotted' ? [2, 4] : dash === 'dash-dot' ? [10, 4, 2, 4] : [];

function ConnectionHead({ x, y, angleDeg, head, color, strokeWidth, headSize }: { x: number; y: number; angleDeg: number; head: ConnectionStyle['endHead']; color: string; strokeWidth: number; headSize?: number }) {
  if (head === 'none' || !head) return null;
  const size = headSize ?? Math.max(9, strokeWidth * 2.4 + 6);
  const rad = (angleDeg * Math.PI) / 180;
  const dir = { x: Math.cos(rad), y: Math.sin(rad) };
  const perp = { x: -dir.y, y: dir.x };
  const base = { x: x - dir.x * size, y: y - dir.y * size };
  const half = size * 0.55;
  const l = { x: base.x + perp.x * half, y: base.y + perp.y * half };
  const r = { x: base.x - perp.x * half, y: base.y - perp.y * half };
  if (head === 'arrow' || head === 'block') {
    const w = head === 'block' ? half * 1.6 : half;
    const lp = { x: base.x + perp.x * w, y: base.y + perp.y * w };
    const rp = { x: base.x - perp.x * w, y: base.y - perp.y * w };
    return <Line points={[x, y, lp.x, lp.y, rp.x, rp.y]} closed fill={color} stroke={color} strokeWidth={1} strokeLinejoin="round" />;
  }
  if (head === 'open') return <Path data={`M ${l.x} ${l.y} L ${x} ${y} L ${r.x} ${r.y}`} stroke={color} strokeWidth={strokeWidth} strokeLinejoin="round" />;
  if (head === 'diamond') return <RegularPolygon x={base.x} y={base.y} sides={4} radius={size * 0.62} rotation={angleDeg + 45} fill={color} stroke={color} strokeWidth={1} />;
  if (head === 'circle') return <Circle x={base.x} y={base.y} radius={size * 0.45} fill={color} />;
  if (head === 'square') return <Rect x={base.x - size * 0.45} y={base.y - size * 0.45} width={size * 0.9} height={size * 0.9} rotation={angleDeg} fill={color} />;
  return null;
}

function ConnectionView({ connection, document, points, accent, selected }: {
  connection: ProjectDocument['connections'][number]; document: ProjectDocument; points: number[]; accent: string; selected: boolean;
}) {
  const { tokens } = useTheme();
  if (!points.length) return null;
  const from = { x: points[0], y: points[1] }, to = { x: points.at(-2)!, y: points.at(-1)! };
  const style = connection.style ?? {};
  const color = canvasInk(style.color ?? accent, [colorToHex(tokens.background)]);
  const selectionColor = canvasInk(accent, [colorToHex(tokens.background), colorToHex(tokens.card)]);
  const strokeWidth = style.strokeWidth ?? 2;
  const dash = style.dash === 'custom' ? style.customDash ?? [8, 5] : dashPattern(style.dash ?? 'dashed');
  const lastX = points[points.length - 2], lastY = points[points.length - 1];
  const prevX = points[points.length - 4] ?? points[0], prevY = points[points.length - 3] ?? points[1];
  const endAngle = (Math.atan2(lastY - prevY, lastX - prevX) * 180) / Math.PI;
  const startAngle = (Math.atan2(points[1] - points[3], points[0] - points[2]) * 180) / Math.PI;
  const pathProps = { bezier: connection.routing === 'curve', tension: connection.routing === 'elbow' && style.rounded ? 0.14 : 0 };
  return <Group name={`connection:${connection.id}`}><Group opacity={style.opacity ?? 1}>
    <Line points={points} stroke={color} strokeWidth={strokeWidth} dash={dash} hitStrokeWidth={14 / document.camera.scale} {...pathProps} />
    <ConnectionHead x={lastX} y={lastY} angleDeg={endAngle} head={style.endHead ?? 'arrow'} color={color} strokeWidth={strokeWidth} headSize={style.headSize} />
    <ConnectionHead x={points[0]} y={points[1]} angleDeg={startAngle} head={style.startHead ?? 'none'} color={color} strokeWidth={strokeWidth} headSize={style.headSize} />
    {style.label && <Text x={(from.x + to.x) / 2 - 60} y={(from.y + to.y) / 2 - 10} width={120} align="center" text={style.label} fontSize={14} fill={color} />}
    </Group>
    {selected && <Group name="editor-decoration" opacity={1}>
      {connection.routing === 'elbow' && connection.waypoints?.map((p, i) => <Circle key={i} name={'waypoint:' + i + ' editor-decoration'} x={p.x} y={p.y} radius={4 / document.camera.scale} fill={colorToHex(tokens.card)} stroke={selectionColor} strokeWidth={1.5 / document.camera.scale} hitStrokeWidth={12 / document.camera.scale}/>)}
      <Line points={points} stroke={selectionColor} strokeWidth={1.5 / document.camera.scale} dash={[6 / document.camera.scale, 4 / document.camera.scale]} listening={false} {...pathProps}/>
      {([{ side: 'from', point: from }, { side: 'to', point: to }] as const).map(({ side, point }) => <Rect key={side} name={`endpoint-${side} editor-decoration`} x={point.x - 4 / document.camera.scale} y={point.y - 4 / document.camera.scale} width={8 / document.camera.scale} height={8 / document.camera.scale} fill={colorToHex(tokens.card)} stroke={selectionColor} strokeWidth={1.5 / document.camera.scale} hitStrokeWidth={10 / document.camera.scale}
        onMouseEnter={event => { event.target.getStage()!.container().style.cursor = 'crosshair'; }} onMouseLeave={event => { event.target.getStage()!.container().style.cursor = ''; }}/>) }
    </Group>}

  </Group>;
}

export function CanvasStage({ editor, document, viewport, tool, arrowRouting, selected, trimMode, analysis, placementGhost, onSelect, onTool, onSpacePan, onOpenNote, onOpenInspector }: {
  editor: Editor; document: ProjectDocument; viewport: { width: number; height: number }; tool: Tool; selected: string[];
  arrowRouting: 'straight' | 'elbow';
  trimMode: boolean;
  analysis: Record<string, MediaAnalysis>;
  placementGhost?: CanvasObject | null;
  onSelect(ids: string[]): void; onTool(tool: Tool): void; onSpacePan(): void; onOpenNote(noteId: string): void; onOpenInspector(tab?: string): void;
}) {
  const { t } = useLanguage();
  const { tokens, theme } = useTheme();
  const gridEnabled = useCanvasPreferencesStore(state => state.snapToGrid);
  const gridSize = theme.presentation.gridSize;
  const gridPoint = (point: Point, bypass = false) => gridEnabled && !bypass ? snapToGrid(point, gridSize) : point;
  const gridAnchor = (point: Point, previous?: Anchor, bypass = false): Anchor => {
    const anchor = connectionAnchorAt(document, point, previous);
    // 对象连接点优先于网格，保持连线附着；Alt 只绕过网格。
    return anchor.kind === 'free' ? { ...anchor, point: gridPoint(point, bypass) } : anchor;
  };
  const beginMove = (start: Point, ids: string[], connections: string[]) => {
    gesture.current = { kind: 'move', start, ids, connections, origin: selectionGridOrigin(document, ids, connections) };
  };
  const accent = colorToHex(tokens.primary);
  const fg = colorToHex(tokens.foreground);
  const assetsById = useMemo(() => {
    const map = new Map<string, ProjectDocument['assets'][number]>();
    for (const asset of document.assets) if (!map.has(asset.id)) map.set(asset.id, asset);
    return map;
  }, [document.assets]);
  const notesById = useMemo(() => {
    const map = new Map<string, Note>();
    for (const note of document.notes) if (!map.has(note.id)) map.set(note.id, note);
    return map;
  }, [document.notes]);
  const markersByMedia = useMemo(() => {
    const map = new Map<string, ProjectDocument['markers']>();
    for (const marker of document.markers) { const markers = map.get(marker.mediaId) ?? []; markers.push(marker); map.set(marker.mediaId, markers); }
    return map;
  }, [document.markers]);
  // 相机平移、主题变化和选择变化共用同一批世界坐标；视口裁剪与实际绘制不重复解析端点。
  const anchors = useMemo(() => buildAnchorIndex(document.objects, document.markers), [document.objects, document.markers]);
  const pathCache = useMemo(() => new WeakMap<ProjectDocument['connections'][number], number[]>(), [anchors]);
  const paths = useMemo(() => document.connections.map(connection => {
    const existing = pathCache.get(connection);
    if (existing) return existing;
    const path = connectionPoints(anchors, connection); pathCache.set(connection, path); return path;
  }), [document.connections, pathCache, anchors]);
  // 项目切换时释放全局峰值缓存，避免相同相对路径命中其他项目。
  useEffect(() => () => clearWaveformCache(), [editor]);
  const playback = usePlaybackStore(state => state.playback);
  const setPlayback = usePlaybackStore(state => state.setPlayback);
  const selectedConnections = useInteractionStore(state => state.selectedConnections);
  const setSelection = useInteractionStore(state => state.setSelection);
  const [connecting, setConnecting] = useState(false);
  const suppressSelectionClick = useRef(false);
  const finishTool = useInteractionStore(state => state.finishTool);
  const onPlayback = (mediaId: string, timeUs: number, play: boolean) => setPlayback({ mediaId, timeUs, play });
  const gesture = useRef<Gesture | null>(null);
  const stageRef = useRef<Konva.Stage | null>(null);
  const firstTextClick = useRef<string | null>(null);
  // 移动与缩放共用一份预览；ref 让松手/取消读取最后一次指针事件，state 负责绘制。
  const transformRef = useRef<CanvasTransformPreview | null>(null);
  const [transform, setTransform] = useState<CanvasTransformPreview | null>(null);
  const setTransformPreview = (preview: CanvasTransformPreview | null) => { transformRef.current = preview; setTransform(preview); };
  const ghosts = useMemo(() => transform ? transformGhosts(transform) : { objects: [], connections: [] }, [transform]);
  const ghostAnchors = useMemo(() => transform && ghosts.connections.length ? buildAnchorIndex(transform.document.objects, transform.document.markers) : anchors, [transform, ghosts, anchors]);
  const attachmentRef = useRef<Anchor | undefined>(undefined);
  const [connectionFeedback, setConnectionFeedback] = useState<{ point: Point | null; connection?: ProjectDocument['connections'][number] } | null>(null);
  // 新建箭头和端点编辑共用吸附命中、滞回与高亮；预览和松手提交使用同一目标。
  const clearAttachment = () => { attachmentRef.current = undefined; setConnectionFeedback(null); };
  const snapConnection = (connection: ProjectDocument['connections'][number], side: 'from' | 'to', point: Point, creating = false, bypass = false) => {
    // 自动附着到对象边缘时，和 connectionPoints 使用相同的对端中心，保证高亮与线端重合。
    const toward = resolveAnchor(anchors, connection[side === 'from' ? 'to' : 'from']) ?? point;
    const anchor = gridAnchor(point, attachmentRef.current, bypass);
    attachmentRef.current = anchor;
    const preview = { ...connection, [side]: anchor };
    setConnectionFeedback({ point: anchor.kind === 'object' ? resolveAnchor(anchors, anchor, toward) : null, connection: creating ? preview : undefined });
    return preview;
  };
  // 从媒体标记拖出文本批注时的虚影：随指针显示 220×72 文本框，悬停文本对象时给出目标命中反馈。
  const [markerGhost, setMarkerGhost] = useState<{ x: number; y: number; targetId: string | null } | null>(null);
  const [panCullCenter, setPanCullCenter] = useState<Point | null>(null);
  // 使用屏幕像素作为预挂载余量，窗口越大也不会额外解码数屏不可见字形和图片。
  const overscan = 256;
  const panTo = (stage: Konva.Stage, point: Point, follow = true) => {
    if (stage.x() === point.x && stage.y() === point.y) return;
    const active = gesture.current;
    if (follow && active?.kind === 'pan') {
      const distance = Math.max(Math.abs(point.x - active.cullCenter.x), Math.abs(point.y - active.cullCenter.y));
      if (distance >= overscan * .75) {
        active.cullCenter = point;
        // 普通长拖提前挂入下一段。单个鼠标事件跨越全部缓冲区时，在移动之前补齐新视口。
        if (distance >= overscan) flushSync(() => setPanCullCenter(point));
        else setPanCullCenter(point);
      }
    }
    stage.position(point);
    const canvas = stage.container().closest<HTMLElement>('.canvas');
    if (canvas) canvas.style.backgroundPosition = gridBackgroundPosition({ ...point, scale: stage.scaleX() }, theme.presentation.grid, gridSize);
  };
  const endPan = (stage: Konva.Stage, active: Extract<Gesture, { kind: 'pan' }>, point: Point) => {
    if (active.frame !== null) cancelAnimationFrame(active.frame);
    panTo(stage, point, false); stage.listening(true); setPanCullCenter(null);
    // 即使紧接着点击对象，也用最后一帧的位置命中。
    for (const layer of stage.getLayers()) if (layer.isListening()) layer.drawHit();
  };
  const cancel = () => {
    const active = gesture.current;
    if (active?.kind === 'pan' && stageRef.current) endPan(stageRef.current, active, editor.document.camera);
    gesture.current = null; setConnecting(false); setTransformPreview(null); clearAttachment(); setMarkerGhost(null); editor.cancelPreview();
    previewLine.current?.hide(); previewRect.current?.hide();
    stageRef.current?.position(editor.document.camera);
    const canvas = stageRef.current?.container().closest<HTMLElement>('.canvas');
    if (canvas) canvas.style.backgroundPosition = gridBackgroundPosition(editor.document.camera, theme.presentation.grid, gridSize);
  };
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') cancel(); };
    const mouse = (event: MouseEvent) => { if (event.button === 2 && gesture.current) { event.preventDefault(); cancel(); } };
    const outside = (event: MouseEvent) => { if (gesture.current && !stageRef.current?.container().contains(event.target as Node)) cancel(); };
    addEventListener('keydown', key); addEventListener('mousedown', mouse); addEventListener('mouseup', outside); addEventListener('blur', cancel);
    return () => { removeEventListener('keydown', key); removeEventListener('mousedown', mouse); removeEventListener('mouseup', outside); removeEventListener('blur', cancel); };
  }, [editor, theme.presentation.grid, gridSize]);
  const previewLine = useRef<Konva.Line | null>(null);
  const previewRect = useRef<Konva.Rect | null>(null);
  const space = useRef(false);
  const [editing, setEditing] = useState<{ id: string } | null>(null);
  const editObjectText = (id: string) => {
    onSelect([id]); onOpenInspector(); setEditing({ id });
  };
  const [contextMenu, setContextMenu] = useState<CanvasMenuTarget | null>(null);
  const [viewingStack, setViewingStack] = useState<string | null>(null);
  useEffect(() => {
    const element = stageRef.current?.container(); if (!element) return;
    element.tabIndex = 0;
    const menuKey = (event: KeyboardEvent) => {
      if (tool !== 'select' || !(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
      event.preventDefault(); event.stopPropagation();
      const box = element.getBoundingClientRect(), object = editor.document.objects.find(object => selected.includes(object.id)), camera = editor.document.camera;
      setContextMenu({ x: box.left + (object ? camera.x + object.x * camera.scale : 30), y: box.top + (object ? camera.y + (object.y + object.height) * camera.scale : 30), ids: selected, connections: selectedConnections });
    };
    element.addEventListener('keydown', menuKey); return () => element.removeEventListener('keydown', menuKey);
  }, [editor, selected, selectedConnections, tool]);
  const commitText = (text: RichTextDocument, size: { width: number; height: number }) => {
    if (!editing) return;
    editor.editObjects([editing.id], target => {
      if (isTextObject(target)) { target.text = text; if (target.kind === 'text') { target.width = size.width; target.height = size.height; } }
    });
    setEditing(null);
  };
  useEffect(() => {
    const down = (event: KeyboardEvent) => { if (event.code === 'Space' && !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || (event.target instanceof HTMLElement && event.target.isContentEditable))) space.current = true; };
    const up = (event: KeyboardEvent) => { if (event.code === 'Space') space.current = false; };
    addEventListener('keydown', down); addEventListener('keyup', up);
    return () => { removeEventListener('keydown', down); removeEventListener('keyup', up); };
  }, []);
  const finish = (stage: Konva.Stage, target: Konva.Node, pointer: MouseEvent) => {
    const attached = attachmentRef.current; clearAttachment();
    const active = gesture.current; gesture.current = null; setConnecting(false);
    previewLine.current?.hide(); previewRect.current?.hide();
    if (!active) return;
    setMarkerGhost(null);
    if (active.kind === 'pan') {
      const point = { x: active.camera.x + pointer.clientX - active.start.x, y: active.camera.y + pointer.clientY - active.start.y };
      endPan(stage, active, point);
      editor.updateCamera(camera => { camera.x = point.x; camera.y = point.y; });
      return;
    }
    const rawEnd = worldPoint(stage);
    const end = rawEnd && (active.kind === 'shape' || active.kind === 'text' || active.kind === 'waypoint' ? gridPoint(rawEnd, pointer.altKey) : rawEnd);
    if (!end) { cancel(); return; }
    if (active.kind === 'move' || active.kind === 'resize') {
      const preview = transformRef.current; setTransformPreview(null);
      if (preview) {
        suppressSelectionClick.current = true;
        applyCanvasTransform(editor, preview);
      }
      return;
    }
    if (active.kind === 'endpoint') {
      if (editor.isPreviewing) {
        const anchor = gridAnchor(end, attached, pointer.altKey);
        editor.editConnections([active.id], connection => { connection[active.side] = anchor; }, 'preview');
        editor.commitPreview();
      }
      return;
    }
    if (active.kind === 'waypoint') {
      if (editor.isPreviewing) {
        editor.editConnections([active.id], connection => { if (connection.waypoints?.[active.index]) connection.waypoints[active.index] = end; }, 'preview');
        editor.commitPreview();
      }
      return;
    }
    if (active.kind === 'scale-time' || active.kind === 'trim' || active.kind === 'crop' || active.kind === 'shape-adjust') { editor.commitPreview(); return; }
    if (active.kind === 'shape') {
      const dragged = Math.hypot(end.x - active.start.x, end.y - active.start.y) * document.camera.scale >= 3;
      const object: CanvasObject = { id: crypto.randomUUID(), kind: active.shape, x: dragged ? Math.min(active.start.x, end.x) : end.x, y: dragged ? Math.min(active.start.y, end.y) : end.y, width: dragged ? Math.max(12, Math.abs(end.x - active.start.x)) : 180, height: dragged ? Math.max(12, Math.abs(end.y - active.start.y)) : 100, groupId: null, fill: 'transparent', stroke: accent, text: emptyCanvasText(), fontSize: 18, color: fg, align: 'center' };
      editor.addObject(object); onSelect([object.id]); finishTool(); return;
    }
    if (active.kind === 'scrub') {
      const media = document.objects.find(item => item.id === active.mediaId);
      if (media?.kind === 'media') onPlayback(media.id, Math.round(Math.max(media.inUs, Math.min(media.outUs, media.inUs + (end.x - media.x) / media.pixelsPerSecond * 1_000_000))), false);
      return;
    }
    if (active.kind === 'marquee') {
      const left = Math.min(active.start.x, end.x), right = Math.max(active.start.x, end.x);
      const top = Math.min(active.start.y, end.y), bottom = Math.max(active.start.y, end.y);
      if ((right - left) * document.camera.scale < 3 && (bottom - top) * document.camera.scale < 3) return;
      setSelection(document.objects.filter(item => item.x < right && item.x + (item.kind === 'media' ? mediaWidth(item) : item.width) > left && item.y < bottom && item.y + item.height > top).map(item => item.id), document.connections.filter((connection, i) => connectionIntersectsRect(anchors, connection, { left, right, top, bottom }, paths[i])).map(connection => connection.id));
      return;
    }
    if (active.kind === 'text') {
      const dragged = Math.hypot(end.x - active.start.x, end.y - active.start.y) * document.camera.scale > 6;
      if (!dragged && active.existing) {
        finishTool(); editObjectText(active.existing); return;
      }
      const object: CanvasObject = { id: crypto.randomUUID(), kind: 'text', x: dragged ? Math.min(active.start.x, end.x) : end.x, y: dragged ? Math.min(active.start.y, end.y) : end.y,
        width: dragged ? Math.max(80, Math.abs(end.x - active.start.x)) : CANVAS_TEXT_WIDTH, height: dragged ? Math.max(42, Math.abs(end.y - active.start.y)) : 42,
        groupId: null, text: emptyCanvasText(), fontSize: 18, color: fg, align: 'left' };
      editor.addObject(object); onSelect([object.id]); finishTool(); setEditing({ id: object.id });
      return;
    }
    if (active.kind === 'brush') {
      if (active.points.length < 2) return;
      const xs = active.points.map(point => point.x), ys = active.points.map(point => point.y);
      editor.addObject({ id: crypto.randomUUID(), kind: 'stroke', x: Math.min(...xs), y: Math.min(...ys), width: Math.max(1, Math.max(...xs) - Math.min(...xs)), height: Math.max(1, Math.max(...ys) - Math.min(...ys)), groupId: null, points: active.points, color: fg, strokeWidth: 3 });
      finishTool();
      return;
    }
    const targetId = objectIdFromNode(target);
    if (Math.hypot(end.x - active.start.x, end.y - active.start.y) < 8) return;
    if (active.markerId) {
      const targetObject = document.objects.find(item => item.id === targetId);
      const textId = editor.annotateMarker(active.markerId, targetObject?.kind === 'text' ? targetObject.id : end);
      if (textId) { onSelect([textId]); setEditing({ id: textId }); }
    } else editor.execute(draft => {
      const from: Anchor = active.anchor ?? (active.sourceId ? { kind: 'object', objectId: active.sourceId, ...(active.pointId ? { pointId: active.pointId } : {}) } : { kind: 'free', point: active.start });
      const to = gridAnchor(end, attached, pointer.altKey);
      draft.connections.push({ id: crypto.randomUUID(), from, to, routing: arrowRouting });
    });
    finishTool();
  };
  const editingObject = document.objects.find(item => item.id === editing?.id);
  const cullCamera = panCullCenter ?? document.camera, scale = document.camera.scale;
  const visible = {
    left: (-cullCamera.x - overscan) / scale,
    top: (-cullCamera.y - overscan) / scale,
    right: (viewport.width - cullCamera.x + overscan) / scale,
    bottom: (viewport.height - cullCamera.y + overscan) / scale
  };
  const worldBounds = useMemo(() => document.objects.map(object => {
    // 文本框在创建/编辑时已经适配正文；仅可能溢出的有字图形需要排版边界。
    const layout = 'fill' in object && !isCanvasTextEmpty(object.text) ? canvasTextLayout(object) : null;
    const width = object.kind === 'media' ? mediaWidth(object) : object.width;
    // 引出角允许拖到气泡外一倍宽高。先合并局部范围，再绕对象中心旋转。
    const tail = object.kind === 'callout' || object.kind === 'speech' ? shapeAdjustmentHandles(object)[0] : undefined;
    const bounds = {
      left: object.x + Math.min(0, layout?.x ?? 0, tail?.x ?? 0),
      right: object.x + Math.max(width, (layout?.x ?? 0) + (layout?.width ?? 0), tail?.x ?? 0),
      top: object.y + Math.min(0, layout?.y ?? 0, tail?.y ?? 0),
      bottom: object.y + Math.max(object.height, (layout?.y ?? 0) + (layout?.height ?? 0), tail?.y ?? 0)
    };
    if (!object.rotation) return bounds;
    // 旋转绕对象中心进行；包含文字溢出的矩形亦需绕同一点变换，以免可见边缘漏绘。
    const angle = object.rotation * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
    const cx = object.x + width/2, cy = object.y + object.height/2;
    const dx = (bounds.left+bounds.right)/2-cx, dy = (bounds.top+bounds.bottom)/2-cy;
    const x = cx+dx*cos-dy*sin, y = cy+dx*sin+dy*cos;
    const hw = (bounds.right-bounds.left)/2, hh = (bounds.bottom-bounds.top)/2;
    const ex = Math.abs(cos)*hw+Math.abs(sin)*hh, ey = Math.abs(sin)*hw+Math.abs(cos)*hh;
    return {left:x-ex,right:x+ex,top:y-ey,bottom:y+ey};
  }), [document.objects]);
  const visibleObjects = useMemo(() => document.objects.filter((object, index) => {
    if (selected.includes(object.id)) return true;
    const bounds = worldBounds[index];
    return bounds.left < visible.right && bounds.right > visible.left && bounds.top < visible.bottom && bounds.bottom > visible.top;
  }), [document.objects, worldBounds, selected, visible.left, visible.top, visible.right, visible.bottom]);
  const stack = document.objects.find(object => object.id === viewingStack);
  const focusCanvas = () => { const element = stageRef.current?.container(); if (element) { element.tabIndex = -1; element.focus({ preventScroll: true }); } };
  useEffect(() => { if (viewingStack && stack?.kind !== 'imageStack') { setViewingStack(null); focusCanvas(); } }, [viewingStack, stack?.kind]);
  async function exportGraphic(ids: string[], lines: string[], format: 'png' | 'svg', save = false) {
    // 关系快照也纳入选中对象之间的连线，单独选择的外部端点固定在原世界位置。
    const snapshot = copyCanvasSelection(editor, ids, lines);
    // 路径使用原画布的障碍物和端点，裁掉未选对象只影响可见内容。
    const exportedLines = new Set(snapshot.connections.map(line => line.id));
    const drawnLines = document.connections.flatMap((connection, i) => exportedLines.has(connection.id) ? [{ connection, points: paths[i] }] : []);
    const objects = snapshot.objects.map(object => canvasDisplayObject(object, tokens));
    const nodes = <>
      {snapshot.objects.map(object => {
        const asset = 'assetId' in object && object.assetId ? assetsById.get(object.assetId) : undefined;
        return <ObjectView key={object.id} object={object} assets={snapshot.assets} assetPath={asset?.status === 'missing' ? undefined : asset?.path} assetKind={asset?.kind} assetName={asset?.name}
          note={object.kind === 'note' ? notesById.get(object.noteId) : undefined} analysis={analysis[object.id]} markers={markersByMedia.get(object.id) ?? noMarkers}
          scale={1} tool="select" selected={false} trimMode={false} onSelect={() => undefined} onSeek={() => undefined}/>;
      })}
      {drawnLines.map(({ connection, points }) => <ConnectionView key={connection.id} connection={connection} points={points} document={snapshot} accent={accent} selected={false}/>)}
    </>;
    await withExportScene(nodes, stage => copyCanvasGraphic(stage, objects, snapshot.connections.map(line => line.id), format, save ? snapshot.name || 'canvas' : undefined));
  }
  return <><Stage ref={stageRef} onContextMenu={event => {
    event.evt.preventDefault();
    const id = objectIdFromNode(event.target);
    const connection = connectionIdFromNode(event.target);
    const keepSelection = !!((id && selected.includes(id)) || (connection && selectedConnections.includes(connection)));
    const ids = keepSelection ? selected : id ? [...editor.expandObjectIds([id])] : [];
    const connections = keepSelection ? selectedConnections : connection ? [connection] : [];
    cancel();
    if (tool === 'select') { setSelection(ids, connections); focusCanvas(); setContextMenu({ x: event.evt.clientX, y: event.evt.clientY, ids, connections }); }
  }} onClick={event => {
    const connection = connectionIdFromNode(event.target);
    if (connection && tool === 'select' && event.evt.button === 0 && !event.evt.ctrlKey && !event.evt.shiftKey && !suppressSelectionClick.current) setSelection([], [connection]);
  }} width={viewport.width} height={viewport.height} x={document.camera.x} y={document.camera.y} scaleX={document.camera.scale} scaleY={document.camera.scale}
    onMouseDown={event => {
      const stage = event.target.getStage(); if (!stage) return;
      if (event.evt.button === 0) { suppressSelectionClick.current = false; focusCanvas(); }
      const hit = document.objects.find(object => object.id === objectIdFromNode(event.target));
      if (event.evt.button === 0 && event.evt.detail === 1) {
        firstTextClick.current = tool === 'select' && hit && !hit.locked && isTextObject(hit) && !space.current ? hit.id : null;
      }
      if (hit?.locked && event.evt.button === 0 && !space.current) { onSelect([...editor.expandObjectIds([hit.id])]); return; }
      if (event.evt.button === 2) { event.evt.preventDefault(); cancel(); return; }
      if (event.evt.button === 1 || space.current) {
        const camera = { x: stage.x(), y: stage.y() };
        gesture.current = { kind: 'pan', start: { x: event.evt.clientX, y: event.evt.clientY }, camera, latest: camera, cullCenter: camera, frame: null };
        stage.listening(false); if (space.current) onSpacePan(); event.evt.preventDefault(); return;
      }
      const point = worldPoint(stage); if (!point) return;
      if (tool === 'text') { gesture.current = { kind: 'text', start: gridPoint(point, event.evt.altKey), existing: hit && isTextObject(hit) ? hit.id : undefined }; return; }
      if (shapeKinds.includes(tool as typeof shapeKinds[number])) { gesture.current = { kind: 'shape', shape: tool as typeof shapeKinds[number], start: gridPoint(point, event.evt.altKey) }; return; }
      if (tool === 'select' && event.evt.button === 0) {
        const connectionId = connectionIdFromNode(event.target);
        if (connectionId) {
          event.evt.preventDefault();
          const side = event.target.name().split(' ')[0];
          if (side.startsWith('waypoint:')) { gesture.current = { kind: 'waypoint', id: connectionId, index: Number(side.slice(9)) }; return; }
          if (side === 'endpoint-from' || side === 'endpoint-to') { setConnecting(true); gesture.current = { kind: 'endpoint', id: connectionId, side: side === 'endpoint-from' ? 'from' : 'to', start: point }; return; }
          const additive = event.evt.ctrlKey || event.evt.shiftKey;
          const connections = additive ? selectedConnections.includes(connectionId) ? selectedConnections.filter(id => id !== connectionId) : [...selectedConnections, connectionId] : selectedConnections.includes(connectionId) ? selectedConnections : [connectionId];
          const ids = additive || selectedConnections.includes(connectionId) ? selected : [];
          setSelection(ids, connections);
          if (connections.includes(connectionId)) beginMove(point, [...editor.expandObjectIds(ids)], connections);
          return;
        }
      }
      const handleName = event.target.name().split(' ')[0];
      if (handleName === 'image-stack-open') return;
      const selectedMedia = selected.length === 1 ? document.objects.find(item => item.id === selected[0]) : undefined;
      if (tool === 'select' && selectedMedia?.kind === 'media') {
        const localX = point.x - selectedMedia.x, localY = point.y - selectedMedia.y;
        const width = mediaWidth(selectedMedia);
        // 手柄按语义区域命中，避免 Konva 的缓存命中图在快速重绘后短暂落后于画面。
        if (!trimMode && localX >= width - 40 && localX <= width && localY >= selectedMedia.height + 5 && localY <= selectedMedia.height + 27) {
          gesture.current = { kind: 'scale-time', mediaId: selectedMedia.id, x: selectedMedia.x, inUs: selectedMedia.inUs, outUs: selectedMedia.outUs, node: null };
          event.evt.preventDefault(); return;
        }
        if (trimMode && playback?.mediaId === selectedMedia.id && localY >= 23 && localY <= 73) {
          const side = Math.abs(localX) <= 10 ? 'in' : Math.abs(localX - width) <= 10 ? 'out' : null;
          if (side) {
            gesture.current = { kind: 'trim', mediaId: selectedMedia.id, side, x: selectedMedia.x, inUs: selectedMedia.inUs, outUs: selectedMedia.outUs, pixelsPerSecond: selectedMedia.pixelsPerSecond, durationUs: document.assets.find(item => item.id === selectedMedia.assetId)?.durationUs ?? selectedMedia.outUs, node: null };
            event.evt.preventDefault(); return;
          }
        }
      }
      if (tool === 'select' && event.target.name() === 'playhead-handle') {
        const mediaId = objectIdFromNode(event.target);
        if (mediaId) { const node = event.target.getParent(); node?.draggable(false); gesture.current = { kind: 'scrub', mediaId, lastPreviewAt: 0, node }; event.evt.preventDefault(); return; }
      }
      if (tool === 'brush') { gesture.current = { kind: 'brush', points: [point] }; return; }
      const sourceId = objectIdFromNode(event.target);
      const source = document.objects.find(item => item.id === sourceId);
      if (source && tool === 'select' && handleName.startsWith('shape-adjust:')) { gesture.current = { kind: 'shape-adjust', object: source, handle: handleName.slice(13) }; event.evt.preventDefault(); return; }
      if (source && handleName.startsWith('connection-port:')) { setConnecting(true); gesture.current = { kind: 'arrow', start: point, sourceId, markerId: null, anchor: gridAnchor(point, undefined, event.evt.altKey) }; return; }
      if (source && handleName.startsWith('connection-point:')) { setConnecting(true); gesture.current = { kind: 'arrow', start: point, sourceId, markerId: null, pointId: handleName.slice(17) }; return; }
      const noteId = handleName.startsWith('note:') ? handleName.slice(5) : null;
      if (noteId && selected.includes(sourceId!) && useInteractionStore.getState().selectedMarker === noteId) {
        gesture.current = { kind: 'arrow', start: point, sourceId, markerId: noteId }; return;
      }
      if (tool === 'arrow') {
        setConnecting(true); gesture.current = { kind: 'arrow', start: point, sourceId, markerId: null, anchor: gridAnchor(point, undefined, event.evt.altKey) }; return;
      }
      if (tool === 'select' && source) {
        if (document.objects.some(object => editor.expandObjectIds(selected.includes(source.id) ? selected : [source.id]).has(object.id) && object.locked)) return;
        if (handleName.startsWith('marker:') || event.target.getParent()?.name().startsWith('marker:')) return;
        if ((handleName === 'crop-move-handle' || handleName.startsWith('crop-resize-')) && source.kind === 'image') { const corner = handleName.replace('crop-resize-', ''); gesture.current = { kind: 'crop', start: point, object: source, crop: source.crop ?? { x: 0, y: 0, width: 1, height: 1 }, ...(corner === handleName ? {} : { corner: corner as 'nw' | 'ne' | 'sw' | 'se' }) }; return; }
        if (/^resize-(nw|ne|sw|se)$/.test(handleName)) { gesture.current = { kind: 'resize', start: point, object: source, corner: handleName.slice(7) as 'nw' | 'ne' | 'sw' | 'se' }; return; }
        if (source.kind === 'media' && handleName !== 'media-drag-handle') return;
        const ids = [...editor.expandObjectIds(selected.includes(source.id) ? selected : [source.id])];
        if (!selected.includes(source.id) && !event.evt.shiftKey && !event.evt.ctrlKey) setSelection(ids, []);
        beginMove(point, ids, selected.includes(source.id) ? selectedConnections : []); return;
      }
      if (tool === 'select' && event.target === stage) { gesture.current = { kind: 'marquee', start: point }; onSelect([]); }
    }}
    onMouseMove={event => {
      const active = gesture.current, stage = event.target.getStage(); if (!active || !stage) return;
      if (active.kind === 'pan') {
        active.latest = { x: active.camera.x + event.evt.clientX - active.start.x, y: active.camera.y + event.evt.clientY - active.start.y };
        if (active.frame === null) {
          // 第一个输入当下生效，同一帧的高频输入共用最终坐标，Konva 的自动绘制保持启用。
          panTo(stage, active.latest);
          active.frame = requestAnimationFrame(() => {
            active.frame = null;
            if (gesture.current === active && stageRef.current === stage) panTo(stage, active.latest);
          });
        }
        return;
      }
      const point = worldPoint(stage); if (!point) return;
      if (active.kind === 'shape-adjust') {
        const source = active.object, angle = (source.rotation ?? 0) * Math.PI / 180;
        const dx = point.x - source.x - source.width / 2, dy = point.y - source.y - source.height / 2;
        const local = { x: dx * Math.cos(angle) + dy * Math.sin(angle) + source.width / 2, y: -dx * Math.sin(angle) + dy * Math.cos(angle) + source.height / 2 };
        const adjustments = adjustedShape(source, active.handle, local);
        editor.editObjects([source.id], target => { if ('fill' in target) target.adjustments = adjustments; }, 'preview');
        return;
      }
      if (active.kind === 'move') {
        const dx = point.x - active.start.x, dy = point.y - active.start.y;
        if (Math.hypot(dx, dy) * document.camera.scale < 3 && !transformRef.current) return;
        const delta = gridEnabled && !event.evt.altKey ? gridMoveDelta(active.origin, { x: dx, y: dy }, gridSize) : { x: dx, y: dy };
        setTransformPreview({ source: document, document: translatedSelection(document, active.ids, active.connections, delta) });
        return;
      }
      if (active.kind === 'resize') {
        const rawDelta = { x: point.x - active.start.x, y: point.y - active.start.y };
        const delta = gridEnabled && !event.evt.altKey ? gridResizeDelta(active.object, active.corner, rawDelta, gridSize) : rawDelta;
        const resized = resizeFromCorner(active.object, active.corner, delta.x, delta.y);
        setTransformPreview({ source: document, document: { ...document, objects: document.objects.map(object => object.id === resized.id ? resized : object) } }); return;
      }
      if (active.kind === 'crop') {
        const dx = (point.x - active.start.x) / active.object.width, dy = (point.y - active.start.y) / active.object.height;
        editor.editObjects([active.object.id], image => {
          if (image?.kind !== 'image') return;
          if (!active.corner) {
            image.crop = { ...active.crop, x: Math.max(0, Math.min(1 - active.crop.width, active.crop.x + dx)), y: Math.max(0, Math.min(1 - active.crop.height, active.crop.y + dy)) };
            return;
          }
          // 裁剪框四角直接修改同一组归一化数据，右侧数值字段会随预览同步刷新。
          const min = .03;
          let left = active.crop.x, top = active.crop.y, right = left + active.crop.width, bottom = top + active.crop.height;
          if (active.corner.includes('w')) left = Math.max(0, Math.min(right - min, left + dx));
          if (active.corner.includes('e')) right = Math.min(1, Math.max(left + min, right + dx));
          if (active.corner.includes('n')) top = Math.max(0, Math.min(bottom - min, top + dy));
          if (active.corner.includes('s')) bottom = Math.min(1, Math.max(top + min, bottom + dy));
          image.crop = { x: left, y: top, width: right - left, height: bottom - top };
        }, 'preview');
        return;
      }
      if (active.kind === 'scrub') {
        // 拖动时暂停播放，并限制视频解码定位频率；松开后再提交精确位置。
        if (performance.now() - active.lastPreviewAt < 80) return;
        const media = document.objects.find(item => item.id === active.mediaId);
        if (media?.kind === 'media') {
          active.lastPreviewAt = performance.now();
          onPlayback(media.id, Math.round(Math.max(media.inUs, Math.min(media.outUs, media.inUs + (point.x - media.x) / media.pixelsPerSecond * 1_000_000))), false);
        }
        return;
      }
      if (active.kind === 'scale-time') {
        const seconds = (active.outUs - active.inUs) / 1_000_000;
        if (seconds > 0) editor.editObjects([active.mediaId], media => {
          if (media?.kind === 'media') media.pixelsPerSecond = Math.min(120, Math.max(10, Math.round((point.x - active.x) / seconds)));
        }, 'preview');
        return;
      }
      if (active.kind === 'trim') {
        const sourceUs = Math.round(active.inUs + (point.x - active.x) / active.pixelsPerSecond * 1_000_000);
        editor.editObjects([active.mediaId], media => {
          if (media?.kind !== 'media') return;
          if (active.side === 'in') media.inUs = Math.max(0, Math.min(active.outUs - 100_000, sourceUs));
          else media.outUs = Math.max(active.inUs + 100_000, Math.min(active.durationUs, sourceUs));
        }, 'preview');
        return;
      }
      if (active.kind === 'waypoint') {
        editor.editConnections([active.id], connection => { if (connection.waypoints?.[active.index]) connection.waypoints[active.index] = gridPoint(point, event.evt.altKey); }, 'preview');
        return;
      }
      if (active.kind === 'endpoint') {
        if (Math.hypot(point.x - active.start.x, point.y - active.start.y) * document.camera.scale < 3 && !editor.isPreviewing) return;
        const connection = document.connections.find(item => item.id === active.id);
        if (!connection) return;
        const preview = snapConnection(connection, active.side, point, false, event.evt.altKey);
        editor.editConnections([active.id], target => { target[active.side] = preview[active.side]; }, 'preview');
        return;
      }
      if (active.kind === 'brush') { active.points.push(point); previewLine.current?.points(active.points.flatMap(item => [item.x, item.y])); previewLine.current?.show(); previewLine.current?.getLayer()?.batchDraw(); return; }
      if (active.kind === 'arrow') {
        const from: Anchor = active.anchor ?? (active.sourceId ? { kind: 'object', objectId: active.sourceId, ...(active.pointId ? { pointId: active.pointId } : {}) } : { kind: 'free', point: active.start });
        if (!active.markerId) { snapConnection({ id: 'preview', from, to: { kind: 'free', point }, routing: arrowRouting }, 'to', point, true, event.evt.altKey); return; }
        previewLine.current?.points([active.start.x, active.start.y, point.x, point.y]);
        previewLine.current?.show(); previewLine.current?.getLayer()?.batchDraw();
        // 从标记拖出批注时，跟随指针显示 220×72 文本框虚影；悬停已有文本对象给出命中反馈。
        if (active.markerId) {
          const hit = document.objects.find(item => item.kind === 'text' && point.x >= item.x && point.x <= item.x + item.width && point.y >= item.y && point.y <= item.y + item.height);
          setMarkerGhost({ x: point.x, y: point.y, targetId: hit?.id ?? null });
        }
        return;
      }
      const previewPoint = active.kind === 'shape' || active.kind === 'text' ? gridPoint(point, event.evt.altKey) : point;
      previewRect.current?.setAttrs({ x: Math.min(active.start.x, previewPoint.x), y: Math.min(active.start.y, previewPoint.y), width: Math.abs(previewPoint.x - active.start.x), height: Math.abs(previewPoint.y - active.start.y), visible: true });
      previewRect.current?.getLayer()?.batchDraw();
    }}
    onMouseUp={event => {
      const stage = event.target.getStage();
      if (!stage) return;
      // Chromium 按用户系统设置提供点击次数。用逻辑对象 ID 配对，文字图层重绘或点到字边缘都可双击。
      const id = objectIdFromNode(event.target);
      const action = gesture.current?.kind;
      const edit = tool === 'select' && event.evt.button === 0 && event.evt.detail === 2 && id && id === firstTextClick.current
        && (action === 'move' || action === 'resize') && !transformRef.current && !space.current;
      finish(stage, event.target, event.evt);
      if (edit && id) editObjectText(id);
    }}
    onWheel={event => {
      event.evt.preventDefault();
      const stage = event.target.getStage();
      const objectId = objectIdFromNode(event.target);
      const object = document.objects.find(item => item.id === objectId);
      if (event.evt.ctrlKey && object?.kind === 'media') {
        // 轨道上 Ctrl + 滚轮只改变时间显示比例，不改变裁剪区间和画布相机。
        editor.editObjects([object.id], target => {
          if (target?.kind === 'media') target.pixelsPerSecond = Math.min(120, Math.max(10, Math.round(target.pixelsPerSecond * (event.evt.deltaY > 0 ? 0.9 : 1.1))));
        });
        return;
      }
      const pointer = stage?.getPointerPosition();
      editor.updateCamera(camera => {
        if (event.evt.ctrlKey && pointer) {
          // 保持指针下的世界坐标不动，避免缩放时画布跳移。
          const worldX = (pointer.x - camera.x) / camera.scale;
          const worldY = (pointer.y - camera.y) / camera.scale;
          const scale = Math.min(4, Math.max(0.2, camera.scale * (event.evt.deltaY > 0 ? 0.9 : 1.1)));
          camera.scale = scale;
          camera.x = pointer.x - worldX * scale;
          camera.y = pointer.y - worldY * scale;
        } else { camera.x -= event.evt.deltaX; camera.y -= event.evt.deltaY; }
      });
    }}
    onDblClick={event => {
      if (tool !== 'select' || event.evt.button !== 0 || space.current) return;
      const id = objectIdFromNode(event.target);
      const object = document.objects.find(item => item.id === id);
      if (!object) return;
      if (isTextObject(object)) return;
      if (object.kind === 'note') { onOpenNote(object.noteId); return; }
      if (object.kind === 'imageStack') { onSelect([object.id]); setViewingStack(object.id); return; }
      if (object.locked) return;
      onSelect([object.id]);
      onOpenInspector();
    }}>
    <Layer>
      {visibleObjects.map(object => { const asset = 'assetId' in object && object.assetId ? assetsById.get(object.assetId) : undefined; const note = object.kind === 'note' ? notesById.get(object.noteId) : undefined; return <ObjectView assets={document.assets} onOpenStack={setViewingStack} scale={document.camera.scale} key={object.id} object={object} tool={tool} selected={selected.includes(object.id) && editing?.id !== object.id} hideText={editing?.id === object.id} trimMode={trimMode && playback?.mediaId === object.id} assetPath={asset?.path} assetName={asset?.name} assetKind={asset?.kind} analysis={analysis[object.id]} markers={(markersByMedia.get(object.id) ?? noMarkers)} playheadUs={playback?.mediaId === object.id ? playback.timeUs : undefined} note={note} onSelect={additive => { if (suppressSelectionClick.current) return; setSelection(additive ? (selected.includes(object.id) ? selected.filter(id => id !== object.id) : [...selected, object.id]) : [object.id], additive ? selectedConnections : []); }} onSeek={(timeUs, play) => onPlayback(object.id, timeUs, play)} />; })}
    </Layer>
    <Layer listening={false}>
      {placementGhost && (() => {
        const asset = 'assetId' in placementGhost ? document.assets.find(item => item.id === placementGhost.assetId) : undefined;
        const note = placementGhost.kind === 'note' ? document.notes.find(item => item.id === placementGhost.noteId) : undefined;
        // 新对象的虚影使用实际画布渲染器、相机缩放和落点，松手后几何保持一致。
        return <ObjectView assets={document.assets} onOpenStack={setViewingStack} scale={document.camera.scale} object={{ ...placementGhost, style: { ...styleOf(placementGhost), opacity: .45 } }} tool="select" selected={false} trimMode={false} assetPath={asset?.path} assetName={asset?.name} assetKind={asset?.kind} markers={[]} note={note} onSelect={() => undefined} onSeek={() => undefined} />;
      })()}
      {markerGhost && !markerGhost.targetId && <Group x={markerGhost.x} y={markerGhost.y} opacity={0.5} listening={false}>
        <Rect width={220} height={72} fill={colorToHex(tokens.card)} stroke={accent} strokeWidth={1} dash={[5, 3]} cornerRadius={6} />
        <Text x={12} y={27} width={196} text={t('拖出笔记', 'Drag to annotate')} fontSize={16} fill={accent} listening={false} />
      </Group>}
      {markerGhost?.targetId && (() => { const target = document.objects.find(item => item.id === markerGhost.targetId); if (!target || target.kind !== 'text') return null; return <Rect x={target.x} y={target.y} width={target.width} height={target.height} stroke={accent} strokeWidth={2} dash={[4, 4]} fill={colorToRgba(tokens.primary, 0.12)} listening={false} />; })()}
    </Layer>
    <Layer>
      {document.connections.map((connection, i) => {
        const points = paths[i];
        if (!points.length || points.every((x,j) => j%2 === 1 || x < visible.left) || points.every((x,j) => j%2 === 1 || x > visible.right) || points.every((y,j) => j%2 === 0 || y < visible.top) || points.every((y,j) => j%2 === 0 || y > visible.bottom)) return null;
        return <ConnectionView key={connection.id} connection={connection} points={points} document={document} accent={accent} selected={selectedConnections.includes(connection.id)} />;
      })}
      <Line ref={previewLine} points={[]} stroke={accent} strokeWidth={2} listening={false} visible={false} />
      <Rect ref={previewRect} stroke={accent} dash={[5, 4]} fill={colorToRgba(tokens.primary, 0.13)} listening={false} visible={false} />
    </Layer>
    <Layer listening={false}>
      {/* 对象和箭头复用原渲染器及同一透明度；原件留在原位，虚影始终在内容上方。 */}
      <Group opacity={0.4}>
        {ghosts.objects.map(ghost => { const asset = 'assetId' in ghost && ghost.assetId ? assetsById.get(ghost.assetId) : undefined; const note = ghost.kind === 'note' ? notesById.get(ghost.noteId) : undefined; return <ObjectView assets={document.assets} onOpenStack={setViewingStack} scale={document.camera.scale} key={ghost.id} object={ghost} tool={tool} selected={false} trimMode={false} assetPath={asset?.path} assetName={asset?.name} assetKind={asset?.kind} analysis={analysis[ghost.id]} markers={markersByMedia.get(ghost.id) ?? noMarkers} note={note} onSelect={() => undefined} onSeek={() => undefined} />; })}
        {transform && ghosts.connections.map(connection => <ConnectionView key={connection.id} connection={connection} points={connectionPoints(ghostAnchors, connection)} document={transform.document} accent={accent} selected={false} />)}
      </Group>
    </Layer>
    <Layer>
      {visibleObjects.filter(object => selected.includes(object.id) && editing?.id !== object.id).map(object => <SelectionOutline key={object.id} object={object} scale={document.camera.scale} accent={accent} surface={colorToHex(tokens.card)} resizable={tool === 'select'} />)}
      {visibleObjects.filter(object => !object.locked && editing?.id !== object.id && (selected.includes(object.id) || connecting || tool === 'arrow')).map(object => {
        const width = object.kind === 'media' ? mediaWidth(object) : object.width;
        return <Group key={object.id} name={`object:${object.id} editor-decoration`} x={object.x + width / 2} y={object.y + object.height / 2} offsetX={width / 2} offsetY={object.height / 2} rotation={object.rotation ?? 0}>
          {DEFAULT_CONNECTION_PORTS.map(port => <Circle key={port.id} name={`connection-port:${port.id} editor-decoration`} x={port.x * width} y={port.y * object.height} radius={4 / document.camera.scale} hitStrokeWidth={10 / document.camera.scale} stroke={canvasInk(accent, [colorToHex(tokens.card)])} strokeWidth={1.5 / document.camera.scale} fill={colorToHex(tokens.card)} onMouseEnter={event => { event.target.getStage()!.container().style.cursor = 'crosshair'; }} onMouseLeave={event => { event.target.getStage()!.container().style.cursor = ''; }}/>) }
        </Group>;
      })}
      {connectionFeedback?.connection && <Group listening={false}><ConnectionView connection={connectionFeedback.connection} points={connectionPoints(anchors, connectionFeedback.connection)} document={document} accent={accent} selected={false} /></Group>}
      {/* 裁剪角点置于附着点上方，二者重合时优先完成当前图片的裁剪操作。 */}
      {tool === 'select' && visibleObjects.map(object => {
        if (object.kind !== 'image' || !object.crop || object.locked || !selected.includes(object.id)) return null;
        const crop = object.crop, scale = document.camera.scale;
        const left = crop.x * object.width, top = crop.y * object.height, right = left + crop.width * object.width, bottom = top + crop.height * object.height;
        return <Group key={`crop-${object.id}`} name={`object:${object.id} editor-decoration`} x={object.x + object.width / 2} y={object.y + object.height / 2} offsetX={object.width / 2} offsetY={object.height / 2} rotation={object.rotation ?? 0}>
          {([['nw', left, top], ['ne', right, top], ['sw', left, bottom], ['se', right, bottom]] as const).map(([corner, x, y]) => <Rect key={corner} name={`crop-resize-${corner}`} x={x - 6 / scale} y={y - 6 / scale} width={12 / scale} height={12 / scale} fill="#e08a27" cornerRadius={2 / scale} hitStrokeWidth={14 / scale} />)}
        </Group>;
      })}
      {tool === 'select' && visibleObjects.filter(object => selected.includes(object.id) && !object.locked && editing?.id !== object.id).map(object => <Group key={`adjust-${object.id}`} name={`object:${object.id} editor-decoration`} x={object.x + object.width / 2} y={object.y + object.height / 2} offsetX={object.width / 2} offsetY={object.height / 2} rotation={object.rotation ?? 0}>
        {shapeAdjustmentHandles(object).map(handle => <RegularPolygon key={handle.id} name={`shape-adjust:${handle.id} editor-decoration`} x={handle.x} y={handle.y} sides={4} radius={6 / document.camera.scale} rotation={0} fill="#facc15" stroke="#713f12" strokeWidth={1.5 / document.camera.scale} hitStrokeWidth={10 / document.camera.scale} onMouseEnter={event => { event.target.getStage()!.container().style.cursor = 'move'; }} onMouseLeave={event => { event.target.getStage()!.container().style.cursor = ''; }}/>) }
      </Group>)}
      {connectionFeedback?.point && <Group x={connectionFeedback.point.x} y={connectionFeedback.point.y} listening={false} name="editor-decoration">
        {/* 固定屏幕尺寸的双环标记表示已经吸附，离开释放半径立即消失。 */}
        <Circle radius={11 / document.camera.scale} fill={colorToRgba(tokens.primary, .18)} stroke={canvasInk(accent, [colorToHex(tokens.card)])} strokeWidth={2 / document.camera.scale} />
        <Circle radius={5 / document.camera.scale} fill={canvasInk(accent, [colorToHex(tokens.card)])} stroke={colorToHex(tokens.card)} strokeWidth={2 / document.camera.scale} />
      </Group>}
    </Layer>
  </Stage>{editing && editingObject && isTextObject(editingObject) && <CanvasTextEditor key={editing.id} object={canvasDisplayObject(editingObject, tokens)} camera={document.camera} onCommit={commitText} onCancel={() => setEditing(null)} />}
    <CanvasObjectMenu target={contextMenu} editor={editor} close={() => setContextMenu(null)} select={onSelect} focus={focusCanvas} editText={id => setEditing({ id })} inspect={onOpenInspector} openStack={setViewingStack} openNote={onOpenNote} connect={() => onTool('arrow')} exportGraphic={exportGraphic}/>
    {stack?.kind === 'imageStack' && <ImageStackViewer key={stack.id} stack={stack} assets={document.assets} editor={editor} onClose={() => setViewingStack(null)} />}
  </>;
}
