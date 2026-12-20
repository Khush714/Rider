import type { ReactNode } from "react";
import { PageHeader } from "@/components/rider-v2/ui";

type Section = { heading: string; body: ReactNode };

const SECTIONS: Section[] = [
  {
    heading: "What we collect",
    body: (
      <>
        Your partner account details (name, mobile number, vehicle and service zone), the documents you submit for
        verification, delivery records, and the location you share while the app is open. We also record whether
        location, notification and network permissions are available so we can explain what is happening in the app.
      </>
    ),
  },
  {
    heading: "How we use it",
    body: (
      <>
        Location is used to match you with nearby deliveries, calculate routes and show customers an accurate arrival
        estimate. Delivery records are used to calculate earnings, payouts, incentives and your performance metrics.
      </>
    ),
  },
  {
    heading: "What others see",
    body: (
      <>
        Customers see your first name, your vehicle and your live position while you are on their delivery. Restaurants
        see your first name and arrival status. We never show customers your phone number, and your documents are never
        shared with customers or restaurants.
      </>
    ),
  },
  {
    heading: "Your controls",
    body: (
      <>
        You can turn off live location sharing in browser settings, change notification preferences in your profile, and
        sign out at any time. Going offline withdraws any pending delivery request and pauses dispatch.
      </>
    ),
  },
  {
    heading: "Retention",
    body: (
      <>
        Delivery records are kept while your account is active so that earnings and payout history stay accurate. You
        can request deletion of your partner account through rider care.
      </>
    ),
  },
  {
    heading: "This environment",
    body: (
      <>
        This deployment runs on sample Savour network data — partner kitchens, customer orders and payouts are generated
        for demonstration. Do not enter real identity documents or payment details.
      </>
    ),
  },
];

export default function PrivacyPage() {
  return (
    <>
      <PageHeader title="Privacy policy" subtitle="How Savour Rider handles your data" backHref="/profile" />
      <article className="px-5 pt-5 pb-8">
        <p className="rounded-2xl bg-canvas-deep/70 px-4 py-3 text-[0.78rem] leading-relaxed text-ink-soft">
          Plain-language summary: we use your location and delivery history to run deliveries and pay you. Nothing more.
        </p>
        <div className="mt-5 space-y-5">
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
          Questions about your data? Reach rider care from the Help &amp; support screen and mention privacy.
        </p>
      </article>
    </>
  );
}
