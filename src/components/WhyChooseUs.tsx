import React from 'react';
import { ShieldCheck, Eye, Network, CheckCircle2, ArrowRight } from 'lucide-react';
import { WebsiteContent } from '../types';
import Reveal from './Reveal';

interface WhyChooseUsProps {
  websiteContent?: WebsiteContent;
  onLearnMore?: () => void;
  onOpenConsultant?: () => void;
}

const DEFAULT_PILLARS = [
  {
    title: 'We Guide the Buyer, Not a Single Lot',
    description:
      'Unlike dealerships trying to push whatever sits on one compound, we search across trusted partner dealerships and verified sources to match your brief.',
  },
  {
    title: 'Inspect and Test-Drive Before Paying',
    description:
      'Zero blind online deposits. We arrange physical viewings, diagnostic inspections, and test-drives so you examine the vehicle before any payment is made.',
  },
  {
    title: 'Custom Off-Website Vehicle Sourcing',
    description:
      'If your preferred vehicle is not displayed on our website—or you found one elsewhere—we help locate, check the source, and coordinate physical inspection.',
  },
  {
    title: 'Direct Settlement Transparency',
    description:
      'Once you have inspected the car, taken a test drive, and satisfied yourself with its condition, you finalize payment directly with the appropriate seller.',
  },
];

export default function WhyChooseUs({ websiteContent, onLearnMore }: WhyChooseUsProps) {
  const sec = websiteContent?.sections;
  const eyebrow = sec?.whyChooseEyebrow || 'Why Jite Auto Deals';
  const headline = sec?.whyChooseHeadline || 'Dedicated Representation for Serious Vehicle Buyers';
  const pillars =
    Array.isArray(sec?.whyChooseItems) && sec.whyChooseItems.length > 0
      ? sec.whyChooseItems
      : DEFAULT_PILLARS;

  const icons = [ShieldCheck, Eye, Network, CheckCircle2];

  return (
    <section id="trust_section" className="cv-auto py-16 sm:py-20 bg-white border-b border-slate-100">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <Reveal>
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 max-w-3xl">
            <div className="space-y-2">
              <p className="text-xs font-mono font-bold uppercase tracking-[0.18em] text-amber-700">
                {eyebrow}
              </p>
              <h2 className="font-display text-2xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-slate-950">
                {headline}
              </h2>
              <p className="text-slate-600 text-sm sm:text-base leading-relaxed font-light">
                We replace guesswork and pressure with honest consultancy, trusted dealership connections, and thorough physical checks before purchase.
              </p>
            </div>
          </div>
        </Reveal>

        <div
          className={`grid grid-cols-1 sm:grid-cols-2 ${
            pillars.length >= 4 ? 'lg:grid-cols-4' : 'lg:grid-cols-3'
          } gap-6 mt-10`}
        >
          {pillars.map((pillar, index) => {
            const Icon = icons[index % icons.length];
            return (
              <Reveal key={index} delay={index * 0.05}>
                <div className="h-full relative rounded-xl border border-slate-200 bg-slate-50/60 p-6 sm:p-7 hover:bg-white hover:border-slate-300 transition-colors flex flex-col justify-between">
                  <div>
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-500/10 text-amber-700 mb-4">
                      <Icon size={20} className="stroke-[2]" />
                    </div>
                    <h3 className="text-base sm:text-lg font-bold font-display text-slate-950 leading-snug">
                      {pillar.title}
                    </h3>
                    <p className="mt-2 text-slate-600 text-xs sm:text-sm leading-relaxed font-light">
                      {pillar.description}
                    </p>
                  </div>
                </div>
              </Reveal>
            );
          })}
        </div>

        <Reveal delay={0.1}>
          <div className="mt-10 flex flex-col sm:flex-row items-center justify-between gap-4 p-6 rounded-xl bg-slate-950 text-white border border-slate-800">
            <div className="space-y-1 text-center sm:text-left">
              <h3 className="font-display text-base font-bold text-white">
                Want to see how our vehicle consultancy works step by step?
              </h3>
              <p className="text-xs text-slate-400 font-light">
                Learn how we coordinate trusted partner dealerships, documentation checks, and inspections.
              </p>
            </div>
            <button
              type="button"
              onClick={onLearnMore}
              className="inline-flex items-center gap-2 px-5 min-h-[44px] py-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold transition-colors active:scale-[0.98] cursor-pointer shrink-0 whitespace-nowrap"
            >
              <span>Learn How We Work</span>
              <ArrowRight size={14} />
            </button>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
