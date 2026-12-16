import React from 'react';
import { ArrowRight, Search } from 'lucide-react';
import { WebsiteContent } from '../types';
import Reveal from './Reveal';

interface ProblemSolutionProps {
  websiteContent?: WebsiteContent;
  onTalkToConsultant?: () => void;
  onFindMyCar?: () => void;
}

export default function ProblemSolution({
  websiteContent,
  onTalkToConsultant,
  onFindMyCar,
}: ProblemSolutionProps) {
  const sec = websiteContent?.sections;
  const problemEyebrow = sec?.problemEyebrow || 'Buyer Challenges';
  const problemHeadline = sec?.problemHeadline || 'Buying a car should not feel like a gamble.';
  const problemDescription =
    sec?.problemDescription ||
    'From untrusted sellers and hidden mechanical faults to overpriced vehicles and endless searching, buying without clear guidance exposes your money to avoidable risk.';

  const solutionEyebrow = sec?.solutionEyebrow || 'Vehicle Consultancy Company';
  const solutionHeadline = sec?.solutionHeadline || 'Honest Guidance Across Trusted Vehicle Sources.';
  const solutionDescription =
    sec?.solutionDescription ||
    'Jite Auto Deals is a vehicle consultancy company—not an ordinary car lot. We help you find suitable vehicles, connect with trusted dealerships and sellers, arrange inspections and test drives, and guide you safely to purchase.';

  const challenges = [
    {
      num: '01',
      title: 'Untrusted Sellers & Unclear History',
      description:
        'Buying from unfamiliar dealers or online listings without independent representation exposes buyers to misrepresentation and documentation headaches.',
    },
    {
      num: '02',
      title: 'Hidden Mechanical or Body Faults',
      description:
        'Fresh paintwork and clean photos can mask engine, transmission, cooling, or structural issues unless properly inspected before payment.',
    },
    {
      num: '03',
      title: 'Overpricing & Market Guesswork',
      description:
        'Without transparent market guidance, it is easy to overpay or settle for a trimmed-down unit that does not match fair value.',
    },
    {
      num: '04',
      title: 'Difficulty Finding the Right Vehicle',
      description:
        'Visiting lot after lot wastes weeks when the exact year, trim, condition, or budget fit you want sits elsewhere in the market.',
    },
    {
      num: '05',
      title: 'Purchase Uncertainty & Pressure',
      description:
        'Buyers deserve time to arrange checks, test-drive thoroughly, and confirm terms directly with the seller without high-pressure tactics.',
    },
  ];

  return (
    <section
      id="buyer_problem_trust_section"
      className="py-16 sm:py-20 bg-slate-50 border-b border-slate-200/80"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
          {/* Left Sticky Narrative & Consultancy Positioning */}
          <Reveal className="lg:col-span-5 lg:sticky lg:top-24 space-y-6">
            <div className="space-y-3">
              <p className="text-xs font-mono font-bold uppercase tracking-[0.18em] text-amber-700">
                {problemEyebrow}
              </p>
              <h2 className="font-display text-2xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-slate-950 leading-tight">
                {problemHeadline}
              </h2>
              <p className="text-slate-600 text-sm sm:text-base leading-relaxed font-light">
                {problemDescription}
              </p>
            </div>

            <div className="p-6 sm:p-7 rounded-2xl bg-slate-950 text-white border border-slate-800 space-y-4">
              <p className="text-[11px] font-mono font-bold uppercase tracking-[0.18em] text-amber-400">
                {solutionEyebrow}
              </p>
              <h3 className="font-display text-lg sm:text-xl font-bold text-white leading-snug">
                {solutionHeadline}
              </h3>
              <p className="text-xs sm:text-sm text-slate-300 font-light leading-relaxed">
                {solutionDescription}
              </p>
              <div className="pt-2 flex flex-wrap items-center gap-3">
                {onFindMyCar && (
                  <button
                    type="button"
                    onClick={onFindMyCar}
                    className="inline-flex items-center gap-2 min-h-[44px] px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold transition-all cursor-pointer"
                  >
                    <Search size={14} />
                    <span>Find Me a Vehicle</span>
                  </button>
                )}
                {onTalkToConsultant && (
                  <button
                    type="button"
                    onClick={onTalkToConsultant}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-400 hover:text-amber-300 transition-colors cursor-pointer py-2"
                  >
                    <span>Speak With a Consultant</span>
                    <ArrowRight size={13} />
                  </button>
                )}
              </div>
            </div>
          </Reveal>

          {/* Right Column: Structured 5-Point Buyer Risk Breakdown */}
          <div className="lg:col-span-7 divide-y divide-slate-200 bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden">
            {challenges.map((item, index) => (
              <Reveal key={item.num} delay={index * 0.04}>
                <div className="p-6 sm:p-7 flex items-start gap-4 sm:gap-6 hover:bg-slate-50/70 transition-colors">
                  <span className="font-mono text-sm font-black text-amber-700 bg-amber-50 border border-amber-200/70 rounded-lg px-2.5 py-1.5 shrink-0 tabular-nums">
                    {item.num}
                  </span>
                  <div className="space-y-1.5">
                    <h3 className="font-display text-base sm:text-lg font-bold text-slate-950 leading-snug">
                      {item.title}
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-600 font-light leading-relaxed">
                      {item.description}
                    </p>
                  </div>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
