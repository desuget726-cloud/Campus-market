import { AlertTriangle, CheckCircle2, MapPin, SearchCheck } from 'lucide-react';

const safetyGuidelines = [
  {
    icon: MapPin,
    title: 'Choose a public campus location',
    description: 'Meet in a familiar, well-lit place with other people around, such as a designated campus handover point.',
  },
  {
    icon: SearchCheck,
    title: 'Inspect the item before confirming',
    description: 'Check the item in person and make sure its condition matches the listing. Ask questions before completing the handover.',
  },
  {
    icon: CheckCircle2,
    title: 'Confirm only after handover',
    description: 'For protected orders, confirm delivery only after you have received and inspected the item. This releases the held payment to the seller.',
  },
];

function SafetyView({ onNavigate }) {
  return (
    <main className="mx-auto w-full max-w-5xl space-y-6 px-4 py-8 text-slate-900 sm:px-6 lg:py-12">
      <section className="rounded-[28px] bg-gradient-to-br from-sky-800 to-blue-700 px-6 py-10 text-white shadow-xl sm:px-10">
        <p className="text-xs font-bold uppercase tracking-[0.25em] text-sky-100">Trade with confidence</p>
        <h1 className="mt-3 text-4xl font-black tracking-tight sm:text-5xl">Campus Safety</h1>
        <p className="mt-4 max-w-2xl text-base leading-7 text-blue-50">
          A few careful steps help make every student-to-student exchange safer and more straightforward.
        </p>
      </section>

      <section aria-label="Safe handover guidelines" className="grid gap-4 md:grid-cols-3">
        {safetyGuidelines.map(({ icon: Icon, title, description }) => (
          <article key={title} className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-sky-50 text-sky-700">
              <Icon className="h-6 w-6" aria-hidden="true" />
            </span>
            <h2 className="mt-5 text-lg font-bold text-slate-900">{title}</h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">{description}</p>
          </article>
        ))}
      </section>

      <section className="flex flex-col gap-4 rounded-3xl border border-amber-200 bg-amber-50 p-6 sm:flex-row sm:items-start sm:p-8">
        <AlertTriangle className="h-6 w-6 shrink-0 text-amber-700" aria-hidden="true" />
        <div>
          <h2 className="font-bold text-amber-950">Keep your account and payment details private</h2>
          <p className="mt-2 text-sm leading-6 text-amber-900">
            Keep transaction conversations in the marketplace, never share passwords or verification codes, and contact support if anything feels suspicious.
          </p>
          <button
            type="button"
            onClick={() => onNavigate?.('contact')}
            className="mt-4 rounded-full bg-amber-900 px-5 py-2.5 text-sm font-bold text-white transition hover:bg-amber-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-700 focus-visible:ring-offset-2"
          >
            Contact support
          </button>
        </div>
      </section>
    </main>
  );
}

export default SafetyView;
