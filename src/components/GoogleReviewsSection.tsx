import React from 'react';
import { ExternalLink, MessageSquarePlus, ShieldCheck, MapPin, Phone, Globe } from 'lucide-react';
import { BusinessSettings } from '../types';
import {
  getBusinessPhoneDisplay,
} from '../utils';
import Reveal from './Reveal';

const READ_GOOGLE_REVIEWS_URL =
  'https://www.google.com/search?sca_esv=ef78c41cfcbb6a6e&hl=en-NG&sxsrf=AKL5yDjbqSMQ-fnd29BaEGDcgLQaXUFc_Q:1797385501762&q=jite+auto+deals+reviews&uds=AE2AFgbBm0frFAyvdk0IiQUBn36p3dGA-U76GKFxoKVpVBG2uTW1sMVsZTd8vik5ifjHiNIzEnK_BNlwoEVOG6qOAdTKsF0W2vEJk9VnxV-38XZomF0bApaMvmV8WX8JDpx_HbeBkdwAn17REKUX0PxAPahG4BbL8ZBIoKcouEEVmRG05tr0LgA61QKVAdkLgZQU4M9io7VNUH1FqFMKxBNP6mLRQc0bvk8FvVxvZD4N1UQTxxmeXoiJA7vVzskwLwWWRTtdrkx6x9alJeH1FoUTPShhOUu0_CyLp5b-Ok8yopUvPl3XyIy2tNoHpZFEdDiVmsdETNeJ58HjSWTny6ssmaj8RkPRF-B0IPRu9YsD1ILaCrIRC6Djxq_NI1OANJOUSV91X989jQlJUvq6ZOiGnthT902FO-gfYXblb1-Q9Gc7flesbgVS4uzRFYwCUc3_3H1TsR08&si=AE1YtOqiKPb2pdLXAi8quZ9vbH4aVq_aX8-3H9iFBLpRNK95c2Bxqlg6dSjVmv_875uCAGUiafsJ9DW02aIYZvb_HFSWj0T-NnISf1K6A6Hj47N09g_VLgwfL_vZh4ROSh29YjX5hVgu&sa=X&ved=2ahUKEwjnhO3i5taYAxXdVEEAHZ_pAIkQk8gLegQIGBAB&ictx=1&biw=360&bih=648&dpr=2';

const LEAVE_GOOGLE_REVIEW_URL = 'https://g.page/r/CX-kOOOgmjtWEAE/review';

interface GoogleReviewsSectionProps {
  businessSettings?: BusinessSettings;
}

export default function GoogleReviewsSection({ businessSettings }: GoogleReviewsSectionProps) {
  const businessName = businessSettings?.businessName?.trim() || 'Jite Auto Deals';
  const phoneDisplay = getBusinessPhoneDisplay(businessSettings);
  const address =
    !businessSettings?.address ||
    businessSettings.address.trim() === 'Lagos, Nigeria (Serving Clients Nationwide)'
      ? 'Abuja, Nigeria (Serving Buyers Nationwide)'
      : businessSettings.address.trim();

  return (
    <section
      id="google_reviews_section"
      aria-labelledby="google_reviews_heading"
      className="cv-auto py-16 sm:py-20 bg-slate-950 text-white border-b border-slate-800 relative overflow-hidden"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 relative z-10">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
          {/* Left: Official Google Business Profile Recognition & Transparency */}
          <Reveal className="lg:col-span-7 space-y-5">
            <p className="text-xs font-mono font-bold uppercase tracking-[0.2em] text-amber-400">
              Verified Google Business Profile
            </p>
            <h2
              id="google_reviews_heading"
              className="font-display text-2xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-white leading-tight"
            >
              Read Verified Customer Reviews on Google.
            </h2>
            <p className="text-slate-300 text-sm sm:text-base font-light leading-relaxed max-w-2xl">
              Transparency matters when choosing who guides your vehicle purchase. We publish our official Google Business Profile openly so prospective buyers can inspect genuine feedback directly on Google before starting a search or inspection.
            </p>

            <div className="pt-2 flex flex-col sm:flex-row items-stretch sm:items-center gap-3 sm:gap-4">
              <a
                href={READ_GOOGLE_REVIEWS_URL}
                target="_blank"
                rel="noopener noreferrer"
                id="btn_read_google_reviews"
                className="inline-flex items-center justify-center gap-2.5 min-h-[48px] px-6 py-3 bg-amber-500 hover:bg-amber-400 active:scale-[0.98] text-slate-950 font-extrabold rounded-xl text-sm transition-all shadow-lg shadow-amber-500/20 whitespace-nowrap"
              >
                <span>Read All Google Reviews</span>
                <ExternalLink size={16} />
              </a>

              <a
                href={LEAVE_GOOGLE_REVIEW_URL}
                target="_blank"
                rel="noopener noreferrer"
                id="btn_leave_google_review"
                className="inline-flex items-center justify-center gap-2 min-h-[48px] px-6 py-3 bg-slate-900 hover:bg-slate-800 active:scale-[0.98] text-white border border-slate-700 hover:border-amber-500/50 font-bold rounded-xl text-sm transition-all whitespace-nowrap"
              >
                <MessageSquarePlus size={16} className="text-amber-400" />
                <span>Leave a Review on Google</span>
              </a>
            </div>
          </Reveal>

          {/* Right: Consistent Official Business Identity Summary Card */}
          <Reveal delay={0.08} className="lg:col-span-5">
            <div className="rounded-2xl bg-slate-900/95 border border-slate-800 p-6 sm:p-7 space-y-5 shadow-xl">
              <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-800">
                <div>
                  <p className="text-[11px] font-mono uppercase tracking-[0.18em] text-amber-400 font-semibold">
                    Official Business Identity
                  </p>
                  <h3 className="font-display text-xl font-bold text-white mt-1">
                    {businessName}
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {businessSettings?.brandTagline || 'Your Trusted Vehicle Consultant.'}
                  </p>
                </div>
                <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-400 flex items-center justify-center shrink-0">
                  <ShieldCheck size={20} />
                </div>
              </div>

              <dl className="space-y-3 text-xs sm:text-sm">
                <div className="flex items-start gap-3">
                  <Globe size={15} className="text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <dt className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                      Official Website
                    </dt>
                    <dd className="text-slate-200 font-mono font-medium">
                      <a href="https://jiteautodeals.com.ng" className="hover:text-amber-400 transition-colors">
                        https://jiteautodeals.com.ng
                      </a>
                    </dd>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <MapPin size={15} className="text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <dt className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                      Service Coverage
                    </dt>
                    <dd className="text-slate-200 font-medium">{address}</dd>
                  </div>
                </div>
                <div className="flex items-start gap-3">
                  <Phone size={15} className="text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <dt className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                      Official Telephone
                    </dt>
                    <dd className="text-slate-200 font-mono font-semibold">
                      +2348180823197 ({phoneDisplay})
                    </dd>
                  </div>
                </div>
              </dl>

              <p className="text-xs text-slate-400 font-light leading-relaxed pt-3 border-t border-slate-800">
                Ratings and customer reviews are hosted independently on Google so you always view up-to-date, unedited client experiences directly from the source.
              </p>
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
