import React, { useEffect } from 'react';
import { ArrowLeft } from 'lucide-react';
import { BusinessSettings, WebsiteContent } from '../types';
import GoogleReviewsSection from './GoogleReviewsSection';
import FinalConversionSection from './FinalConversionSection';

interface ReviewsPageProps {
  businessSettings?: BusinessSettings;
  websiteContent?: WebsiteContent;
  onGoHome: () => void;
  onBrowseCars: () => void;
  onFindMyCar: () => void;
  onTalkToConsultant: () => void;
}

export default function ReviewsPage({
  businessSettings,
  websiteContent,
  onGoHome,
  onBrowseCars,
  onFindMyCar,
  onTalkToConsultant,
}: ReviewsPageProps) {
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  return (
    <div className="bg-slate-950 text-white">
      {/* Page Navigation Banner */}
      <div className="bg-slate-950 text-white pt-10 pb-8 border-b border-slate-800/80">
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
              Verified Business Transparency
            </p>
            <h1 className="font-display text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
              Customer Reviews &amp; Google Business Profile
            </h1>
          </div>
        </div>
      </div>

      {/* Existing Google Business Profile & Reviews Section */}
      <GoogleReviewsSection businessSettings={businessSettings} />

      <FinalConversionSection
        websiteContent={websiteContent}
        onBrowseCars={onBrowseCars}
        onFindMyCar={onFindMyCar}
        onTalkToConsultant={onTalkToConsultant}
      />
    </div>
  );
}
