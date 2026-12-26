"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { calculateCardActionMenuPosition } from "./cardActionMenuPosition.js";

function ActionIcon({ kind }) {
  if (kind === "text") {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2.5 3.5h13" strokeWidth="2.7" />
        <path d="M9 3.5v14" strokeWidth="2.7" />
        <path d="M19 15.25V14.2A1.2 1.2 0 0017.8 13h-3.6a1.2 1.2 0 00-1.2 1.2v3.6a1.2 1.2 0 001.2 1.2h1.05" strokeWidth="1.6" />
        <rect x="15.25" y="15.25" width="6.25" height="6.25" rx="1.15" strokeWidth="1.6" />
      </svg>
    );
  }

  if (kind === "image") {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M6 5V4.5A2.5 2.5 0 018.5 2H19a3 3 0 013 3v10.5a2.5 2.5 0 01-2.5 2.5H19" opacity="0.65" />
        <rect x="2" y="6" width="17" height="16" rx="2.5" strokeWidth="2.2" />
        <circle cx="6.5" cy="10.5" r="1.25" />
        <path d="M3.5 19l4.2-4.4 3.1 3.1 2.4-2.5 4.3 4.2" strokeWidth="2.2" />
      </svg>
    );
  }

  if (kind === "download") {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
        <path d="M7 10l5 5 5-5M12 15V3" />
      </svg>
    );
  }

  if (kind === "delete") {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
        <path d="M10 11v5M14 11v5" />
      </svg>
    );
  }

  if (kind === "extend") {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5 12h14M12 5l7 7-7 7" />
      </svg>
    );
  }

  if (kind === "remix") {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M17 2l4 4-4 4" />
        <path d="M3 11V9a3 3 0 013-3h15M7 22l-4-4 4-4" />
        <path d="M21 13v2a3 3 0 01-3 3H3" />
      </svg>
    );
  }

  if (kind === "copy") {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="9" y="9" width="11" height="11" rx="2" />
        <path d="M15 9V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7a2 2 0 002 2h3" />
      </svg>
    );
  }

  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v4l3 2" />
    </svg>
  );
}

export default function CardActionMenu({
  actions = [],
  triggerLabel = "Card actions",
  mobileOnly = true,
  testId,
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!trigger || !menu) return;

    const rect = trigger.getBoundingClientRect();
    const boundary = trigger.closest("article, [data-card-action-menu-boundary]")
      || trigger.parentElement?.parentElement;
    if (!boundary) return;

    const nextPosition = calculateCardActionMenuPosition(
      rect,
      boundary.getBoundingClientRect(),
      { height: menu.scrollHeight },
      { width: window.innerWidth, height: window.innerHeight },
    );
    setPosition(nextPosition);
  }, []);

  useLayoutEffect(() => {
    if (!open) return undefined;

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    const closeOnEscape = (event) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);

    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [open, position?.layout, updatePosition]);

  if (actions.length === 0) return null;

  const stopCardClick = (event) => event.stopPropagation();
  const rootClass = `absolute right-2 top-2 z-40 ${mobileOnly ? "md:hidden" : ""}`;

  return (
    <div className={rootClass} data-testid={testId} onClick={stopCardClick}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={triggerLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((current) => !current);
        }}
        className="relative z-50 flex h-11 w-11 items-center justify-center rounded-full text-ink-1 active:scale-95"
      >
        <span className="flex h-8 w-8 items-center justify-center rounded-full border border-line-strong bg-surface-1/90 shadow-lg">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <circle cx="5" cy="12" r="1.7" />
            <circle cx="12" cy="12" r="1.7" />
            <circle cx="19" cy="12" r="1.7" />
          </svg>
        </span>
      </button>

      {open && typeof document !== "undefined" && createPortal(
        <>
          <button
            type="button"
            aria-label="Close actions"
            className="fixed inset-0 z-[89] cursor-default bg-transparent"
            onClick={(event) => {
              event.stopPropagation();
              setOpen(false);
            }}
          />
          <div
            ref={menuRef}
            role="menu"
            className={`fixed z-[90] overflow-y-auto overscroll-contain rounded-lg border border-line-strong bg-surface-2/95 p-0.5 shadow-2xl [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${position?.layout === "grid" ? "grid grid-cols-2" : ""}`}
            style={position ? { top: position.top, left: position.left, width: position.width, maxHeight: position.maxHeight } : { top: 0, left: 0, width: 188, visibility: "hidden" }}
            onClick={stopCardClick}
          >
            {actions.map((action) => (
              <button
                key={`${action.kind}-${action.label}`}
                type="button"
                role="menuitem"
                onClick={(event) => {
                  event.stopPropagation();
                  setOpen(false);
                  action.onSelect?.();
                }}
                className={`flex w-full rounded-md font-medium transition-colors ${position?.layout === "grid" ? "min-h-12 flex-col items-center justify-center gap-1 px-1 py-1 text-center text-[10px] leading-3" : "min-h-8 items-center gap-2 px-2 text-left text-xs"} ${
                  action.danger
                    ? "text-danger hover:bg-danger/15 active:bg-danger/20"
                    : "text-ink-1 hover:bg-surface-3 active:bg-line-strong"
                }`}
              >
                <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                  <ActionIcon kind={action.kind} />
                </span>
                <span className="min-w-0 truncate">{action.label}</span>
              </button>
            ))}
          </div>
        </>,
        document.body,
      )}
    </div>
  );
}
