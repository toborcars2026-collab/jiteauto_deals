import React from 'react';
import { ArrowRight, MessageSquare, Search, Eye, KeyRound } from 'lucide-react';
import { WebsiteContent } from '../types';
import Reveal from './Reveal';

interface HowItWorksProps {
  websiteContent?: WebsiteContent;
  onLearnMore?: () => void;
  onOpenConsultant?: () => void;
}

const DEFAULT_STEPS = [
  {
    stepNumber: '01',
    title: 'Share Your Requirement or Pick a Vehicle',
    description:
      'Browse vehicles from our partner network, submit a Find Me a Vehicle request, or send us an external listing you are considering.',
  },
  {
    stepNumber: '02',
    title: 'Match With Trusted Vehicle Sources',
    description:
      'We connect you with reliable partner dealerships and verified sellers matching your model, condition, and realistic budget.',
  },
  {
    stepNumber: '03',
    title: 'Arrange Physical Inspection & Test Drive',
    description:
      'We coordinate an in-person viewing, technician/OBD-II diagnostic inspection, document review, and test drive before any commitment.',
  },
  {
    stepNumber: '04',
    title: 'Satisfy Yourself & Complete Purchase',
    description:
      'Once you inspect the car and are fully satisfied, you finalize payment directly with the appropriate seller with our guidance.',
  },
];

export default function HowItWorks({ websiteContent, onLearnMore }: HowItWorksProps) {
  const sec = websiteContent?.sections;
  const eyebrow = sec?.howItWorksEyebrow || 'Purchase Journey';
  const headline = sec?.howItWorksHeadline || 'How Buying With Jite Auto Deals Works';
  const subheadline =
    sec?.howItWorksSubheadline ||
    'A clear, transparent consultancy process from initial vehicle search through inspection and direct seller settlement.';
  const steps =
    Array.isArray(websiteContent?.services?.steps) && websiteContent.services.steps.length > 0
      ? websiteContent.services.steps.slice(0, 4)
      : DEFAULT_STEPS;

  const icons = [MessageSquare, Search, Eye, KeyRound];

  return (
    <section id="how_it_works" className="cv-auto py-16 sm:py-20 bg-slate-50 border-b border-slate-100">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <Reveal>
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="space-y-2 max-w-3xl">
              <p className="text-xs font-mono font-bold uppercase tracking-[0.18em] text-amber-700">
                {eyebrow}
              </p>
              <h2 className="font-display text-2xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-slate-950">
                {headline}
              </h2>
              <p className="text-slate-600 text-sm sm:text-base leading-relaxed font-light">
                {subheadline}
              </p>
            </div>

            {onLearnMore && (
              <button
                type="button"
                onClick={onLearnMore}
                className="inline-flex items-center gap-2 text-xs font-bold text-amber-800 hover:text-amber-900 transition-colors self-start md:self-auto cursor-pointer whitespace-nowrap"
              >
                <span>See Full Process & Finance Details</span>
                <ArrowRight size={14} />
              </button>
            )}
          </div>
        </Reveal>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 mt-10">
          {steps.map((step, index) => {
            const Icon = icons[index % icons.length];
            const num = step.stepNumber || String(index + 1).padStart(2, '0');
            return (
              <Reveal key={index} delay={index * 0.05}>
                <div className="h-full bg-white border border-slate-200/80 rounded-2xl p-6 hover:shadow-md hover:border-amber-300 transition-all flex flex-col justify-between">
                  <div>
                    <div className="flex items-center justify-between mb-4">
                      <span className="font-mono text-2xl font-black text-amber-500/45 tabular-nums">
                        {num}
                      </span>
                      <div className="w-9 h-9 rounded-xl bg-amber-500/10 text-amber-600 flex items-center justify-center">
                        <Icon size={18} />
                      </div>
                    </div>
                    <h3 className="font-display text-base font-bold text-slate-900 leading-snug">
                      {step.title}
                    </h3>
                    <p className="mt-2 text-slate-600 text-xs sm:text-sm leading-relaxed font-light">
                      {step.description}
                    </p>
                  </div>
                </div>
              </Reveal>
            );
          })}
        </div>
      </div>
    </section>
  );
}
