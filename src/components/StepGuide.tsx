/** A short numbered "how this works" strip in plain words, for people new to the app (defence panel feedback). */
export function StepGuide({ title, steps }: {title: string;steps: string[];}) {
  return (
    <section aria-label={title} className="mb-6 rounded-xl border border-line bg-surface p-4">
      <h2 className="text-sm font-semibold text-ink">{title}</h2>
      <ol className="mt-3 grid gap-3 sm:grid-cols-3">
        {steps.map((s, i) =>
        <li key={s} className="flex items-start gap-3">
            <span aria-hidden="true" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-600 text-sm font-bold text-night">{i + 1}</span>
            <span className="pt-1 text-sm text-ink">{s}</span>
          </li>
        )}
      </ol>
    </section>);

}
