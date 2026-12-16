import React, { useEffect } from 'react';
import { ArrowLeft } from 'lucide-react';
import { WebsiteContent } from '../types';
import FaqSection from './FaqSection';
import FinalConversionSection from './FinalConversionSection';

interface FaqPageProps {
  websiteContent?: WebsiteContent;
  onGoHome: () => void;
  onBrowseCars: () => void;
  onFindMyCar: () => void;
  onTalkToConsultant: () => void;
}

export default function FaqPage({
  websiteContent,
  onGoHome,
  onBrowseCars,
  onFindMyCar,
  onTalkToConsultant,
}: FaqPageProps) {
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  return (
    <div className="bg-slate-50 text-slate-900">
      {/* Page Navigation Banner */}
      <div className="bg-slate-950 text-white pt-10 pb-12 border-b border-slate-800">
        <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              onGoHome();
            }}
            className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-amber-400 font-medium transition-colors cursor-pointer mb-4"
          >
            <ArrowLeft size={14} />
            <span>Back to Home</span>
          </a>

          <div className="space-y-2">
            <p className="text-xs font-mono font-bold uppercase tracking-[0.18em] text-amber-400">
              Buyer Information Center
            </p>
            <h1 className="font-display text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
              Frequently Asked Questions
            </h1>
          </div>
        </div>
      </div>

      {/* Existing FAQ Section */}
      <FaqSection
        websiteContent={websiteContent}
        onFindMyCar={onFindMyCar}
        onTalkToConsultant={onTalkToConsultant}
      />

      <FinalConversionSection
        websiteContent={websiteContent}
        onBrowseCars={onBrowseCars}
        onFindMyCar={onFindMyCar}
        onTalkToConsultant={onTalkToConsultant}
      />
    </div>
  );
}
