export function calculateCardActionMenuPosition(triggerRect, boundaryRect, menuSize, viewportSize) {
  const viewportMargin = 8;
  const boundaryMargin = 6;
  const gap = 6;
  const boundaryLeft = Math.max(viewportMargin, boundaryRect.left + boundaryMargin);
  const boundaryRight = Math.min(viewportSize.width - viewportMargin, boundaryRect.right - boundaryMargin);
  const width = Math.max(0, Math.min(188, boundaryRight - boundaryLeft));
  const left = Math.max(boundaryLeft, boundaryRight - width);
  const visibleTop = Math.max(viewportMargin, boundaryRect.top + boundaryMargin);
  const visibleBottom = Math.min(viewportSize.height - viewportMargin, boundaryRect.bottom - boundaryMargin);
  const desiredHeight = Math.max(0, Math.min(menuSize.height, visibleBottom - visibleTop));
  const above = Math.max(0, triggerRect.top - gap - visibleTop);
  const below = Math.max(0, visibleBottom - triggerRect.bottom - gap);
  const placeAbove = desiredHeight > below && above > below;
  const available = placeAbove ? above : below;
  const maxHeight = Math.max(0, Math.min(desiredHeight, available || visibleBottom - visibleTop));
  const top = placeAbove
    ? Math.max(visibleTop, triggerRect.top - gap - maxHeight)
    : Math.min(visibleBottom - maxHeight, triggerRect.bottom + gap);

  return {
    top,
    left,
    width,
    maxHeight,
    placement: placeAbove ? "above" : "below",
    layout: width < 160 ? "grid" : "list",
  };
}
