import React from 'react';
import { ShieldCheck, FileCheck, SearchCheck, MapPin, ArrowRight } from 'lucide-react';
import Reveal from './Reveal';

interface RealProofSectionProps {
  onFindMyCar?: () => void;
  onSourceCar?: () => void;
}

export default function RealProofSection({ onFindMyCar, onSourceCar }: RealProofSectionProps) {
  const pillars = [
    {
      icon: SearchCheck,
      kicker: '01 · Off-Website Search',
      title: 'Custom Sourcing Beyond Public Listings',
      description:
        'Need a specific year, trim, or budget not currently displayed online? We search across trusted partner dealerships and verified sellers in Abuja, Lagos, and beyond.',
      location: 'Nationwide Sourcing Desk',
    },
    {
      icon: ShieldCheck,
      kicker: '02 · Pre-Purchase Inspection',
      title: 'Physical & Diagnostic Checks Arranged',
      description:
        'Before any payment is made, we coordinate an in-person inspection covering engine health, transmission shifts, cooling, suspension, and OBD-II fault scanning.',
      location: 'Abuja, Lagos & Partner Stands',
    },
    {
      icon: FileCheck,
      kicker: '03 · Paperwork & Test Drive',
      title: 'Documentation Review & Road Test',
      description:
        'We guide buyers through VIN verification, customs duty document review, and an on-road test drive so you satisfy yourself before settling with the seller.',
      location: 'Direct Buyer Protection',
    },
  ];

  return (
    <section
      id="sourcing_inspection_section"
      className="cv-auto py-16 sm:py-20 bg-white border-b border-slate-200/80"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <Reveal>
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="space-y-2 max-w-3xl">
              <p className="text-xs font-mono font-bold uppercase tracking-[0.18em] text-amber-700">
                Sourcing & Inspection Standards
              </p>
              <h2 className="font-display text-2xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-slate-950">
                Vehicle Sourcing & Inspection Information
              </h2>
              <p className="text-slate-600 text-sm sm:text-base font-light leading-relaxed">
                How our consultancy coordinates external vehicle sourcing, physical inspections, documentation checks, and road tests prior to purchase.
              </p>
            </div>

            {(onFindMyCar || onSourceCar) && (
              <div className="flex flex-wrap items-center gap-3 self-start md:self-auto">
                {onFindMyCar && (
                  <button
                    type="button"
                    onClick={onFindMyCar}
                    className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <span>Find Me a Vehicle</span>
                    <ArrowRight size={13} className="text-amber-400" />
                  </button>
                )}
                {onSourceCar && (
                  <button
                    type="button"
                    onClick={onSourceCar}
                    className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 hover:border-amber-500 text-slate-900 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <span>Evaluate External Car</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </Reveal>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 sm:gap-8 mt-10">
          {pillars.map((act, idx) => {
            const Icon = act.icon;
            return (
              <Reveal key={idx} delay={idx * 0.05}>
                <div className="h-full p-7 sm:p-8 rounded-2xl bg-slate-50/70 border border-slate-200 hover:bg-white hover:border-amber-400 hover:shadow-md transition-all flex flex-col justify-between">
                  <div>
                    <div className="flex items-center justify-between mb-4">
                      <span className="text-[11px] font-mono font-bold uppercase tracking-[0.16em] text-amber-700">
                        {act.kicker}
                      </span>
                      <div className="w-9 h-9 rounded-xl bg-slate-900 text-amber-400 flex items-center justify-center shrink-0">
                        <Icon size={18} />
                      </div>
                    </div>

                    <h3 className="font-display text-lg font-bold text-slate-950">
                      {act.title}
                    </h3>

                    <p className="mt-2 text-xs sm:text-sm text-slate-600 font-light leading-relaxed">
                      {act.description}
                    </p>
                  </div>

                  <div className="mt-6 pt-4 border-t border-slate-200/80 flex items-center gap-1.5 text-xs text-slate-500 font-medium">
                    <MapPin size={13} className="text-amber-600 shrink-0" />
                    <span>{act.location}</span>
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
