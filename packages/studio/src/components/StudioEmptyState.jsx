export default function StudioEmptyState({ kicker, title, description }) {
  return (
    <div
      data-studio-empty-state
      className="flex min-h-full w-full min-w-0 flex-col items-center justify-center gap-3 px-3 py-10 text-center"
    >
      {kicker ? (
        <span className="max-w-full font-serif text-base italic leading-snug text-ink-2 [overflow-wrap:anywhere] sm:text-[19px]">
          {kicker}
        </span>
      ) : null}
      <h1 className="max-w-full text-[28px] font-bold leading-tight tracking-[-0.02em] text-ink-1 [overflow-wrap:anywhere] sm:text-[40px]">
        {title}
      </h1>
      <p className="max-w-[440px] text-[13px] leading-relaxed text-ink-3 [overflow-wrap:anywhere]">
        {description}
      </p>
    </div>
  );
}
