import React, { useEffect } from 'react';
import { ArrowLeft } from 'lucide-react';
import { WebsiteContent } from '../types';
import ProblemSolution from './ProblemSolution';
import WhyChooseUs from './WhyChooseUs';
import FinalConversionSection from './FinalConversionSection';

interface WhyJitePageProps {
  websiteContent?: WebsiteContent;
  onGoHome: () => void;
  onBrowseCars: () => void;
  onFindMyCar: () => void;
  onHowItWorks: () => void;
  onTalkToConsultant: () => void;
}

export default function WhyJitePage({
  websiteContent,
  onGoHome,
  onBrowseCars,
  onFindMyCar,
  onHowItWorks,
  onTalkToConsultant,
}: WhyJitePageProps) {
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  return (
    <div className="bg-slate-50 text-slate-900">
      {/* Page Navigation Banner */}
      <div className="bg-slate-950 text-white pt-10 pb-12 border-b border-slate-800">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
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

          <div className="space-y-2 max-w-3xl">
            <p className="text-xs font-mono font-bold uppercase tracking-[0.18em] text-amber-400">
              Vehicle Consultancy Overview
            </p>
            <h1 className="font-display text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
              Why Choose Jite Auto Deals
            </h1>
          </div>
        </div>
      </div>

      {/* Existing Buyer Challenges & Consultancy Positioning Section */}
      <ProblemSolution
        websiteContent={websiteContent}
        onTalkToConsultant={onTalkToConsultant}
        onFindMyCar={onFindMyCar}
      />

      {/* Existing Dedicated Buyer Representation Section */}
      <WhyChooseUs
        websiteContent={websiteContent}
        onLearnMore={onHowItWorks}
        onOpenConsultant={onTalkToConsultant}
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
