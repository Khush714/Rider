"use client";

import { useState } from "react";
import { ApiRequestError, apiRequest } from "@/components/rider-v2/providers";
import {
  Button,
  Card,
  PageHeader,
  TextAreaField,
  buttonStyles,
  cx,
  useToast,
} from "@/components/rider-v2/ui";
import { Icon } from "@/components/rider-v2/icons";
import { SUPPORT_ISSUE_CATEGORIES } from "@/lib/redesign/network-data";

const FAQS: { question: string; answer: string }[] = [
  {
    question: "A delivery isn't showing in my app",
    answer:
      "Pull down to refresh your home screen. If you were assigned a delivery you'll see it as a request first — deliveries only appear as active once you accept them.",
  },
  {
    question: "How are my earnings calculated?",
    answer:
      "Every completed delivery pays a ₹30 base fare plus ₹9.50 per delivery kilometre. Customer tips are passed to you in full, and every third completed delivery of the day unlocks a ₹50 incentive.",
  },
  {
    question: "When do I get paid?",
    answer:
      "Completed deliveries land in your available balance immediately. You can request a payout any time above ₹100, and it settles to your registered bank account within 24 hours. Weekly settlements are visible in your payout history.",
  },
  {
    question: "Why can't I go offline?",
    answer:
      "You can't go offline while a delivery is in progress. Finish the current delivery first, then switch off availability from your dashboard.",
  },
  {
    question: "The customer isn't answering the phone",
    answer:
      "Use Report an issue on the delivery screen and choose “I can't reach the customer”. Rider care will try to reach them and guide you on what to do next. Never leave the order unattended in a public place.",
  },
];

export default function SupportPage() {
  const toast = useToast();
  const [category, setCategory] = useState<string>(SUPPORT_ISSUE_CATEGORIES[0]);
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [reference, setReference] = useState<string | null>(null);

  const submit = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const result = await apiRequest<{ reference: string }>("/api/rider-compat/support", {
        method: "POST",
        body: JSON.stringify({ category, message: message.trim() || null }),
      });
      setReference(result.reference);
      setMessage("");
      toast({
        tone: "success",
        title: "Support request raised",
        message: `Reference ${result.reference}. Rider care will reach out shortly.`,
      });
    } catch (requestError) {
      const err = requestError as ApiRequestError;
      toast({ tone: "error", title: "Couldn't send that", message: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <PageHeader title="Help & support" subtitle="We're here whenever you need us" backHref="/home" />

      <div className="space-y-5 px-5 pt-5 pb-6">
        <Card className="border-brand/15">
          <div className="flex items-center gap-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-brand-tint text-brand">
              <Icon name="headset" className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[0.95rem] font-bold text-ink">Rider care</p>
              <p className="text-[0.79rem] text-ink-soft">24×7 for active deliveries</p>
            </div>
            <a href="tel:+918040001234" className={buttonStyles({ size: "sm" })}>
              <Icon name="phone" className="h-3.5 w-3.5" />
              Call
            </a>
          </div>
          <p className="mt-3 rounded-2xl bg-canvas-deep px-3.5 py-2.5 text-[0.76rem] leading-snug text-ink-soft">
            Pull over safely before calling. For anything urgent during a delivery, use{" "}
            <span className="font-semibold text-ink">Report an issue</span> on the delivery screen — it sends us your
            live location and order details.
          </p>
        </Card>

        <section>
          <h2 className="mb-3 px-1 text-[0.95rem] font-bold tracking-tight text-ink">Raise a request</h2>
          {reference ? (
            <Card className="border-success/25 bg-success-soft text-success">
              <div className="flex items-start gap-3">
                <Icon name="check" className="mt-0.5 h-5 w-5 shrink-0" strokeWidth={2.2} />
                <div>
                  <p className="text-[0.92rem] font-bold">Request received</p>
                  <p className="mt-1 text-[0.82rem] leading-relaxed">
                    Reference <span className="tnum font-bold">{reference}</span>. Rider care will reach out on your
                    registered number. You can raise another request any time.
                  </p>
                  <Button variant="secondary" size="sm" className="mt-3" onClick={() => setReference(null)}>
                    Raise another
                  </Button>
                </div>
              </div>
            </Card>
          ) : (
            <Card>
              <div className="grid gap-2">
                {SUPPORT_ISSUE_CATEGORIES.map((option) => {
                  const selected = category === option;
                  return (
                    <button
                      key={option}
                      type="button"
                      onClick={() => setCategory(option)}
                      aria-pressed={selected}
                      className={cx(
                        "flex min-h-12 items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-left text-[0.86rem] font-semibold transition",
                        selected ? "border-brand bg-brand-tint text-brand" : "border-line-strong bg-surface text-ink",
                      )}
                    >
                      {option}
                      {selected ? <Icon name="check" className="h-4 w-4" strokeWidth={2.4} /> : null}
                    </button>
                  );
                })}
              </div>
              <TextAreaField
                label="What happened? (optional)"
                className="mt-4"
                rows={3}
                maxLength={500}
                placeholder="Share the order code and what you need help with."
                value={message}
                onChange={(event) => setMessage(event.target.value)}
              />
              <Button fullWidth className="mt-4" loading={submitting} onClick={() => void submit()}>
                {submitting ? "Sending…" : "Send to rider care"}
              </Button>
            </Card>
          )}
        </section>

        <section>
          <h2 className="mb-3 px-1 text-[0.95rem] font-bold tracking-tight text-ink">Common questions</h2>
          <div className="sv-card divide-y divide-line/70 p-0">
            {FAQS.map((faq) => (
              <details key={faq.question} className="group p-4">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-[0.88rem] font-semibold text-ink">
                  {faq.question}
                  <Icon
                    name="chevronDown"
                    className="h-4 w-4 shrink-0 text-ink-muted transition-transform group-open:rotate-180"
                  />
                </summary>
                <p className="mt-2.5 text-[0.83rem] leading-relaxed text-ink-soft">{faq.answer}</p>
              </details>
            ))}
          </div>
        </section>

        <p className="flex items-start gap-2 rounded-2xl bg-canvas-deep/70 px-4 py-3 text-[0.74rem] leading-snug text-ink-soft">
          <Icon name="shield" className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
          Never use your phone while riding. Stop in a safe place before calling, messaging or updating a delivery.
        </p>
      </div>
    </>
  );
}
