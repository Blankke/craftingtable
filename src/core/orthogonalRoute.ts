// 使用示例：orthogonalRoute(source, connection, from, to)；自动折线共享对象空间索引并经过用户指定的中间点。
import type { Anchor, AnchorSource, CanvasObject, ProjectDocument } from './document';
import { objectBounds } from './graphLayout';

type Point = { x: number; y: number };
type Rect = ReturnType<typeof objectBounds> & { id: string };
const cell = 256, padding = 12;
const cache = new WeakMap<object, ReturnType<typeof buildObstacles>>();
function buildObstacles(objects: CanvasObject[]) {
  const cells = new Map<string, Rect[]>(), large: Rect[] = [], all: Rect[] = [];
  for (const object of objects) {
    const raw = objectBounds(object);
    const rect = { id: object.id, left: raw.left-padding, right: raw.right+padding, top: raw.top-padding, bottom: raw.bottom+padding };
    all.push(rect);
    const x1 = Math.floor(rect.left/cell), x2 = Math.floor(rect.right/cell), y1 = Math.floor(rect.top/cell), y2 = Math.floor(rect.bottom/cell);
    if (![x1,x2,y1,y2].every(Number.isSafeInteger) || (x2-x1+1)*(y2-y1+1) > 256) { large.push(rect); continue; }
    for (let x=x1; x<=x2; x++) for (let y=y1; y<=y2; y++) {
      const key = x+','+y, bucket = cells.get(key) ?? []; bucket.push(rect); cells.set(key, bucket);
    }
  }
  return (a: Point, b: Point) => {
    const x1=Math.floor(Math.min(a.x,b.x)/cell), x2=Math.floor(Math.max(a.x,b.x)/cell);
    const y1=Math.floor(Math.min(a.y,b.y)/cell), y2=Math.floor(Math.max(a.y,b.y)/cell);
    if (![x1,x2,y1,y2].every(Number.isSafeInteger) || (x2-x1+1)*(y2-y1+1) > 256) return all;
    const candidates = new Set(large);
    for(let x=x1; x<=x2; x++) for(let y=y1; y<=y2; y++) for(const rect of cells.get(x+','+y) ?? []) candidates.add(rect);
    return [...candidates];
  };
}
const contains = (r: Rect, p: Point) => p.x > r.left && p.x < r.right && p.y > r.top && p.y < r.bottom;
const crosses = (r: Rect, a: Point, b: Point) => Math.max(a.x,b.x)>r.left && Math.min(a.x,b.x)<r.right && Math.max(a.y,b.y)>r.top && Math.min(a.y,b.y)<r.bottom;
function compact(points: Point[]) {
  const result: Point[] = [];
  for (const p of points) {
    const last = result.at(-1), previous = result.at(-2);
    if (last && p.x === last.x && p.y === last.y) continue;
    if (previous && last && ((previous.x === last.x && last.x === p.x && (last.y-previous.y)*(p.y-last.y)>=0) || (previous.y === last.y && last.y === p.y && (last.x-previous.x)*(p.x-last.x)>=0))) result.pop();
    result.push(p);
  }
  return result;
}
function routeLeg(a: Point, b: Point, query: ReturnType<typeof buildObstacles>, skip: Set<string>): Point[] {
  const obstacles = (p: Point, q: Point) => query(p,q).filter(r => !skip.has(r.id) && !contains(r,a) && !contains(r,b) && crosses(r,p,q));
  function blockers(points: Point[]) { return new Set(points.slice(1).flatMap((p,i) => obstacles(points[i],p))); }
  const direct = [a,{x:b.x,y:a.y},b], alternate = [a,{x:a.x,y:b.y},b];
  const first = blockers(direct);
  if (!first.size) return compact(direct);
  const second = blockers(alternate);
  if (!second.size) return compact(alternate);
  const known = new Set([...first,...second]);
  // 首选最短无障碍三段通道。新遇到的障碍扩展下一轮边界；图密集时仍有有限的搜索成本。
  for (let pass=0; pass<6; pass++) {
    const lanesX = new Set<number>(), lanesY = new Set<number>();
    for (const rect of known) { lanesX.add(rect.left); lanesX.add(rect.right); lanesY.add(rect.top); lanesY.add(rect.bottom); }
    const lanes = [...Array.from(lanesX,x=>[a,{x,y:a.y},{x,y:b.y},b]), ...Array.from(lanesY,y=>[a,{x:a.x,y},{x:b.x,y},b])];
    const length = (points: Point[]) => points.slice(1).reduce((sum,p,i)=>sum+Math.abs(p.x-points[i].x)+Math.abs(p.y-points[i].y),0);
    lanes.sort((left,right)=>length(left)-length(right));
    const size = known.size;
    for (const candidate of lanes) {
      const hits = blockers(candidate);
      if (!hits.size) return compact(candidate);
      for (const r of hits) known.add(r);
    }
    if (size === known.size || known.size>48) break;
  }
  // 交错的障碍屏风需要多次转弯。在其边界组成的直角网格上做广度优先搜索。
  const nearby = [...known];
  const xs = [...new Set([a.x,b.x,...nearby.flatMap(r=>[r.left,r.right])])].sort((l,r)=>l-r);
  const ys = [...new Set([a.y,b.y,...nearby.flatMap(r=>[r.top,r.bottom])])].sort((l,r)=>l-r);
  if (xs.length*ys.length>12_000) return compact(direct);
  const start = ys.indexOf(a.y)*xs.length + xs.indexOf(a.x), end = ys.indexOf(b.y)*xs.length + xs.indexOf(b.x);
  const prior = new Map<number,number>([[start,start]]), queue = [start];
  const locate = (index: number) => ({ x: xs[index%xs.length], y: ys[Math.floor(index/xs.length)] });
  for (let i=0; i<queue.length && !prior.has(end); i++) {
    const index=queue[i], x=index%xs.length, y=Math.floor(index/xs.length), p=locate(index);
    for (const [nx,ny] of [[x+1,y],[x,y+1],[x-1,y],[x,y-1]]) {
      if (nx<0 || nx>=xs.length || ny<0 || ny>=ys.length) continue;
      const next = ny*xs.length+nx;
      if (prior.has(next) || obstacles(p,locate(next)).length) continue;
      prior.set(next,index); queue.push(next);
    }
  }
  if (!prior.has(end)) return compact(direct);
  const path = [b];
  for(let index=end; index!==start;) { index=prior.get(index)!; path.push(locate(index)); }
  return compact(path.reverse());
}
export function orthogonalRoute(source: AnchorSource, connection: ProjectDocument['connections'][number], from: Point, to: Point): number[] {
  let query = 'owners' in source ? cache.get(source) : undefined;
  if (!query) { query = buildObstacles(source.objects); if ('owners' in source) cache.set(source,query); }
  const skip = new Set<string>();
  function lead(anchor: Anchor, point: Point): Point {
    if (anchor.kind === 'time') {
      const marker = 'marks' in source ? source.marks.get(anchor.markerId) : source.markers.find(m => m.id === anchor.markerId);
      if (marker) skip.add(marker.mediaId);
      return point;
    }
    if (anchor.kind !== 'object') return point;
    const object = 'owners' in source ? source.owners.get(anchor.objectId) : source.objects.find(item => item.id === anchor.objectId || (item.kind === 'imageStack' && item.images.some(image => image.id === anchor.objectId)));
    if (!object) return point;
    // 端口先从图形向外走到安全边界，背向目标的连接也不应穿过自己的形状。
    const box = objectBounds(object);
    const dx = (point.x - (box.left+box.right)/2) / Math.max(1, box.right-box.left);
    const dy = (point.y - (box.top+box.bottom)/2) / Math.max(1, box.bottom-box.top);
    if (dx===0 && dy===0) { skip.add(object.id); return point; }
    return Math.abs(dx) >= Math.abs(dy)
      ? { x: dx < 0 ? Math.min(point.x,box.left-padding) : Math.max(point.x,box.right+padding), y:point.y }
      : { x:point.x, y: dy < 0 ? Math.min(point.y,box.top-padding) : Math.max(point.y,box.bottom+padding) };
  };
  const knots = [lead(connection.from,from), ...(connection.waypoints ?? []), lead(connection.to,to)], result: Point[] = [from];
  for (let i=1; i<knots.length; i++) result.push(...routeLeg(knots[i-1],knots[i],query,skip));
  const points = compact([...result,to]).flatMap(point=>[point.x,point.y]);
  return points.length===2 ? [...points,...points] : points;
}
