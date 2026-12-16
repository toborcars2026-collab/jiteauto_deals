import React, { useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import { FaqItemContent, WebsiteContent } from '../types';
import { DEFAULT_WEBSITE_CONTENT } from '../utils';
import Reveal from './Reveal';

interface FaqSectionProps {
  websiteContent?: WebsiteContent;
  onFindMyCar?: () => void;
  onTalkToConsultant?: () => void;
}

export default function FaqSection({
  websiteContent,
  onFindMyCar,
  onTalkToConsultant,
}: FaqSectionProps) {
  const rawFaqs: FaqItemContent[] =
    Array.isArray(websiteContent?.faqs) && websiteContent.faqs.length > 0
      ? websiteContent.faqs
      : DEFAULT_WEBSITE_CONTENT.faqs;

  const publishedFaqs = rawFaqs.filter((item) => item && item.isPublished !== false && item.question && item.answer);
  const [openId, setOpenId] = useState<string | null>(publishedFaqs[0]?.id || null);

  if (publishedFaqs.length === 0) return null;

  return (
    <section
      id="faq_section"
      aria-labelledby="faq_heading"
      className="cv-auto py-16 sm:py-20 bg-slate-50 border-b border-slate-200/80"
    >
      <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
        <Reveal>
          <div className="text-center space-y-3">
            <p className="text-xs font-mono font-bold uppercase tracking-[0.18em] text-amber-700">
              Frequently Asked Questions
            </p>
            <h2
              id="faq_heading"
              className="font-display text-2xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-slate-950"
            >
              Common Questions From Vehicle Buyers
            </h2>
            <p className="text-slate-600 text-sm sm:text-base font-light max-w-2xl mx-auto">
              Clear answers about how our vehicle consultancy, partner dealerships, custom sourcing, and pre-purchase inspections work.
            </p>
          </div>
        </Reveal>

        <div className="mt-10 space-y-3">
          {publishedFaqs.map((faq, idx) => {
            const faqKey = faq.id || `faq-${idx}`;
            const isOpen = openId === faqKey;
            const panelId = `faq-panel-${faqKey}`;
            const triggerId = `faq-trigger-${faqKey}`;
            return (
              <div
                key={faqKey}
                className="rounded-2xl bg-white border border-slate-200/90 overflow-hidden shadow-xs transition-colors hover:border-amber-300"
              >
                <h3>
                  <button
                    type="button"
                    id={triggerId}
                    aria-expanded={isOpen}
                    aria-controls={panelId}
                    onClick={() => setOpenId(isOpen ? null : faqKey)}
                    className="w-full px-6 py-5 text-left flex items-center justify-between gap-4 cursor-pointer"
                  >
                    <span className="font-display text-sm sm:text-base font-bold text-slate-950 leading-snug">
                      {faq.question}
                    </span>
                    <ChevronDown
                      size={18}
                      className={`text-amber-700 shrink-0 transition-transform duration-200 ${
                        isOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                </h3>
                <div
                  id={panelId}
                  role="region"
                  aria-labelledby={triggerId}
                  hidden={!isOpen}
                  className="px-6 pb-5 pt-0 text-xs sm:text-sm text-slate-600 font-light leading-relaxed border-t border-slate-100"
                >
                  <p className="pt-4">{faq.answer}</p>
                </div>
              </div>
            );
          })}
        </div>

        {(onFindMyCar || onTalkToConsultant) && (
          <div className="mt-10 text-center flex flex-wrap items-center justify-center gap-4 text-xs sm:text-sm">
            {onFindMyCar && (
              <button
                type="button"
                onClick={onFindMyCar}
                className="inline-flex items-center gap-2 min-h-[44px] px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold transition-colors cursor-pointer"
              >
                <Search size={14} className="text-amber-400" />
                <span>Start a Vehicle Search</span>
              </button>
            )}
            {onTalkToConsultant && (
              <button
                type="button"
                onClick={onTalkToConsultant}
                className="font-semibold text-amber-800 hover:text-amber-900 underline underline-offset-4 cursor-pointer py-2"
              >
                Ask a Consultant Directly
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
