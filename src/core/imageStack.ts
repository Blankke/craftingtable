// 使用示例：在 editor.execute 的草稿中调用 removeStackMemberImages(draft, stackId, new Set([imageId]), true)，将照片放回画布。
import type { CanvasObject, ProjectDocument } from './document';

type Stack = Extract<CanvasObject, { kind: 'imageStack' }>;
type Image = Stack['images'][number];

// 成员以原封面的尺寸为单位，绕当前叠图中心缩放和旋转；恢复后继续使用原图片身份。
export function expandedStackImages(stack: Stack, members = stack.images): Image[] {
  const scaleX = stack.width / stack.images[0].width, scaleY = stack.height / stack.images[0].height;
  const angle = (stack.rotation ?? 0) * Math.PI / 180;
  return members.map(image => {
    const width = image.width * scaleX, height = image.height * scaleY;
    const cx = image.x * scaleX + width / 2 - stack.width / 2, cy = image.y * scaleY + height / 2 - stack.height / 2;
    return { ...image, x: stack.x + stack.width / 2 + cx * Math.cos(angle) - cy * Math.sin(angle) - width / 2,
      y: stack.y + stack.height / 2 + cx * Math.sin(angle) + cy * Math.cos(angle) - height / 2,
      width, height, rotation: (image.rotation ?? 0) + (stack.rotation ?? 0), groupId: stack.groupId };
  });
}

// 排序和移除封面共用尺寸及旋转中心补偿，下一次拆开时其余照片保持原来的世界坐标。
export function updateStackCover(stack: Stack, previous: Image): void {
  const cover = stack.images[0];
  if (cover.id === previous.id) return;
  const width = cover.width * (stack.width / previous.width), height = cover.height * (stack.height / previous.height);
  const dx = (width - stack.width) / 2, dy = (height - stack.height) / 2, angle = (stack.rotation ?? 0) * Math.PI / 180;
  stack.x += dx * Math.cos(angle) - dy * Math.sin(angle) - dx;
  stack.y += dx * Math.sin(angle) + dy * Math.cos(angle) - dy;
  stack.width = width; stack.height = height;
}

export function removeStackMemberImages(draft: ProjectDocument, stackId: string, memberIds: ReadonlySet<string>, keepDetachedImages = false): void {
  const index = draft.objects.findIndex(object => object.id === stackId), stack = draft.objects[index];
  if (stack?.kind !== 'imageStack' || stack.locked) return;
  const removed = stack.images.filter(image => memberIds.has(image.id));
  if (!removed.length || removed.some(image => image.locked)) return;
  const remaining = stack.images.filter(image => !memberIds.has(image.id));
  const detached = keepDetachedImages ? expandedStackImages(stack, removed) : [];
  const removedIds = new Set(keepDetachedImages ? [] : removed.map(image => image.id));
  if (remaining.length > 1) {
    const previous = stack.images[0];
    stack.images = remaining;
    updateStackCover(stack, previous);
    draft.objects.splice(index + 1, 0, ...detached);
  } else {
    // 剩余单图接管容器上的线；若全被踢出，原封面仍在画布上，可承接容器上的线。
    const restored = expandedStackImages(stack, remaining);
    draft.objects.splice(index, 1, ...restored, ...detached);
    const replacement = restored[0] ?? detached[0];
    if (replacement) {
      for (const connection of draft.connections) for (const anchor of [connection.from, connection.to]) {
        if (anchor.kind === 'object' && anchor.objectId === stackId) { anchor.objectId = replacement.id; delete anchor.pointId; }
      }
    } else removedIds.add(stackId);
  }
  if (removedIds.size) draft.connections = draft.connections.filter(connection =>
    ![connection.from, connection.to].some(anchor => anchor.kind === 'object' && removedIds.has(anchor.objectId)));
}
