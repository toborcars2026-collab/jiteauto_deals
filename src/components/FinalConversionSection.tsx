import React from 'react';
import { Car, Search, MessageSquare, ArrowRight } from 'lucide-react';
import { WebsiteContent } from '../types';

interface FinalConversionSectionProps {
  websiteContent?: WebsiteContent;
  onBrowseCars?: () => void;
  onFindMyCar: () => void;
  onTalkToConsultant: () => void;
}

export default function FinalConversionSection({
  websiteContent,
  onBrowseCars,
  onFindMyCar,
  onTalkToConsultant,
}: FinalConversionSectionProps) {
  const headline =
    websiteContent?.headerFooter?.footerCtaHeadline ||
    'Ready to Find Your Next Vehicle With Guidance?';
  const subtext =
    websiteContent?.headerFooter?.footerCtaSubtext ||
    'Browse current partner availability or tell us what you want to buy—we will help you navigate your options safely.';

  return (
    <section
      id="final_conversion_section"
      className="cv-auto py-16 sm:py-20 lg:py-24 bg-slate-950 text-white border-t border-slate-800/80"
    >
      <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 text-center space-y-6">
        <p className="text-[11px] font-mono font-semibold uppercase tracking-[0.2em] text-amber-400">
          Next Step · Your Vehicle Search
        </p>

        <h2 className="font-display text-3xl sm:text-4xl font-extrabold tracking-tight text-white leading-tight">
          {headline}
        </h2>

        <p className="text-slate-300 text-base sm:text-lg max-w-xl mx-auto leading-relaxed">
          {subtext}
        </p>

        <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-3">
          {onBrowseCars && (
            <button
              type="button"
              id="final_btn_browse_cars"
              onClick={onBrowseCars}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[48px] px-7 py-3 bg-amber-500 hover:bg-amber-400 active:scale-[0.98] text-slate-950 font-bold rounded-lg text-sm transition-colors cursor-pointer select-none group"
            >
              <Car size={17} />
              <span>Browse Available Vehicles</span>
              <ArrowRight size={15} className="group-hover:translate-x-1 transition-transform" />
            </button>
          )}

          <button
            type="button"
            id="final_btn_find_my_car"
            onClick={onFindMyCar}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[48px] px-6 py-3 bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-slate-700 hover:border-slate-500 font-semibold rounded-lg text-sm transition-colors cursor-pointer select-none"
          >
            <Search size={16} className="text-amber-400" />
            <span>Find Me a Vehicle</span>
          </button>
        </div>

        <div className="pt-1">
          <button
            type="button"
            id="final_btn_talk_consultant"
            onClick={onTalkToConsultant}
            className="inline-flex items-center gap-2 text-xs sm:text-sm font-semibold text-amber-400 hover:text-amber-300 transition-colors cursor-pointer"
          >
            <MessageSquare size={14} />
            <span>Have a quick question? Talk to a Consultant</span>
          </button>
        </div>
      </div>
    </section>
  );
}
