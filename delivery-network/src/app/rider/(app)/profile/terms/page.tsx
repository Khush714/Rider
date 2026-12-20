import type { ReactNode } from "react";
import { PageHeader } from "@/components/rider-v2/ui";

const SECTIONS: { heading: string; body: ReactNode }[] = [
  {
    heading: "Using Savour Rider",
    body: (
      <>
        Savour Rider is the delivery-partner app for the Savour network. You must hold a valid licence and vehicle
        documents, and keep your profile information accurate. Only operate the app when your vehicle is safely
        stationary.
      </>
    ),
  },
  {
    heading: "Deliveries and status updates",
    body: (
      <>
        New delivery requests are offered to you by the Savour dispatch network. Requests expire after 45 seconds.
        Delivery status is controlled by the network: assigned (10% progress), picked up (60%) and delivered (100%),
        with arrival confirmations in between. Updating a delivery twice is safe — the network ignores repeats.
      </>
    ),
  },
  {
    heading: "Earnings and payouts",
    body: (
      <>
        Each completed delivery pays a ₹30 base fare plus ₹9.50 per delivery kilometre. Customer tips are passed to you in
        full. Every third completed delivery of a day unlocks a ₹50 incentive. Earnings appear in your available balance
        once the delivery is marked complete. Payouts can be requested above ₹100 and settle to your registered bank
        account within 24 hours; pending payouts are shown in your payout history.
      </>
    ),
  },
  {
    heading: "Cancellations",
    body: (
      <>
        You can cancel an accepted delivery before you collect the order. After pickup, cancellations must go through
        rider care so the customer is looked after. Repeated cancellations may affect your acceptance rate and access to
        requests.
      </>
    ),
  },
  {
    heading: "Account status",
    body: (
      <>
        Accounts under review cannot go online until verification is cleared. Suspended accounts are signed out and must
        contact rider care. You can go offline whenever you need a break, but only after completing an active delivery.
      </>
    ),
  },
  {
    heading: "Safety",
    body: (
      <>
        Never use your phone while riding. Pull over safely before accepting a request, calling a customer, or updating a
        delivery. If you feel unsafe at a pickup or drop location, withdraw to a safe place and raise an issue from the
        delivery screen.
      </>
    ),
  },
  {
    heading: "Demonstration environment",
    body: (
      <>
        This deployment uses sample network data. Deliveries, restaurants, customer names, addresses and payouts are
        generated for demonstration and do not represent real transactions.
      </>
    ),
  },
];

export default function TermsPage() {
  return (
    <>
      <PageHeader title="Terms & conditions" subtitle="The rules of delivering with Savour" backHref="/profile" />
      <article className="px-5 pt-5 pb-8">
        <div className="mt-1 space-y-5">
          {SECTIONS.map((section, index) => (
            <section key={section.heading}>
              <h2 className="flex items-baseline gap-2 text-[0.98rem] font-bold tracking-tight text-ink">
                <span className="tnum text-[0.78rem] font-bold text-brand">{String(index + 1).padStart(2, "0")}</span>
                {section.heading}
              </h2>
              <p className="mt-2 text-[0.88rem] leading-relaxed text-ink-soft">{section.body}</p>
            </section>
          ))}
        </div>
        <p className="mt-8 text-[0.74rem] leading-snug text-ink-muted">
          By going online you accept these terms. Rider care can clarify anything from the Help &amp; support screen.
        </p>
      </article>
    </>
  );
}
