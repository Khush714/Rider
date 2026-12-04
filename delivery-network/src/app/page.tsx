import Link from "next/link";

const features = [
  ["Constraint-based dispatch", "Eligibility, distance, workload, prep-time alignment and fairness — never random."],
  ["Concurrency-safe assignment", "Database-enforced single owner per delivery. No double acceptance, ever."],
  ["Proof-backed completion", "Server-verified delivery OTP, geofenced pickup and drop, audited exceptions."],
  ["Immutable earnings ledger", "Append-only, idempotent entries. Payouts marked paid only with a bank reference."],
];

export default function Home() {
  return (
    <main className="min-h-dvh bg-canvas">
      <div className="mx-auto max-w-6xl px-6 pb-20 pt-10">
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/icon.svg" alt="" width={36} height={36} className="rounded-xl" />
            <span className="text-lg font-extrabold tracking-tight">Savour <span className="text-brand">Delivery Network</span></span>
          </div>
          <span className="hidden items-center gap-2 rounded-full border border-line bg-white px-3 py-1.5 text-xs font-semibold text-ink-2 sm:flex">
            <span className="h-2 w-2 rounded-full bg-go" /> Bharuch, Gujarat · Live
          </span>
        </header>

        <section className="mt-16 grid items-center gap-12 lg:grid-cols-[1.1fr_.9fr]">
          <div>
            <p className="mb-4 inline-block rounded-full bg-brand-50 px-3 py-1 text-xs font-bold uppercase tracking-wider text-brand-600">Logistics platform</p>
            <h1 className="text-5xl font-extrabold leading-[1.05] tracking-tight text-ink sm:text-6xl">
              Every order,<br />delivered with <span className="text-brand">precision</span>.
            </h1>
            <p className="mt-6 max-w-xl text-lg text-ink-2">
              Savour&apos;s own delivery fleet — rider app, real-time dispatch, live operations and a financial-grade earnings ledger, integrated with Savour Marketplace and Merchant.
            </p>
            <div className="mt-9 flex flex-wrap gap-3">
              <Link href="/rider" className="btn btn-brand">Open Rider App</Link>
              <Link href="/admin" className="btn btn-primary">Operations Console</Link>
            </div>
            <p className="mt-4 text-sm text-ink-3">Rider app is an installable PWA — open on an Android phone and choose “Add to Home screen”.</p>
          </div>

          <div className="card relative overflow-hidden p-6">
            <div className="mb-5 flex items-center justify-between">
              <div className="text-sm font-semibold text-ink-2">Delivery lifecycle</div>
              <span className="chip bg-go-50 text-go">End-to-end</span>
            </div>
            {["Marketplace request", "Dispatch & offer", "Restaurant arrival", "Pickup confirmed", "Customer OTP", "Earnings ledger"].map((s, i) => (
              <div key={s} className="flex items-center gap-4 py-2.5">
                <div className={`grid h-8 w-8 shrink-0 place-items-center rounded-full text-sm font-bold ${i === 5 ? "bg-go text-white" : "bg-ink text-white"}`}>{i + 1}</div>
                <div className="flex-1 border-b border-line pb-2.5 font-medium">{s}</div>
              </div>
            ))}
          </div>
        </section>

        <section className="mt-20 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {features.map(([t, d]) => (
            <div key={t} className="card p-5">
              <div className="mb-3 h-9 w-9 rounded-xl bg-ink" />
              <div className="font-bold">{t}</div>
              <p className="mt-1.5 text-sm leading-relaxed text-ink-3">{d}</p>
            </div>
          ))}
        </section>
      </div>
    </main>
  );
}
