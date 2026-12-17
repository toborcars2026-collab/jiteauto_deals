import React from 'react';
import { calculateDepositBreakdown, formatCurrency } from '../utils';

interface DepositPlanNoticeProps {
  price: number;
  variant?: 'card' | 'detailed' | 'inline';
  theme?: 'light' | 'dark';
  isSold?: boolean;
  className?: string;
}

export default function DepositPlanNotice({
  price,
  variant = 'card',
  theme = 'light',
  isSold = false,
  className = '',
}: DepositPlanNoticeProps) {
  const { sellingPrice, initialDeposit, remainingBalance } = calculateDepositBreakdown(price);

  if (sellingPrice <= 0) {
    return null;
  }

  if (variant === 'inline') {
    const isDark = theme === 'dark';
    return (
      <div
        className={`rounded-xl border px-3 py-2 ${
          isDark
            ? 'bg-slate-950/80 border-slate-800 text-slate-200'
            : 'bg-amber-50/70 border-amber-200/80 text-slate-800'
        } ${isSold ? 'opacity-70' : ''} ${className}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span
            className={`text-[11px] font-bold tracking-tight ${
              isDark ? 'text-amber-400' : 'text-amber-900'
            }`}
          >
            40% Initial Deposit Available
          </span>
          <span
            className={`text-[10px] font-mono ${
              isDark ? 'text-slate-400' : 'text-slate-600'
            }`}
          >
            Outright payment also available
          </span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono tabular-nums">
          <span className={isDark ? 'text-slate-300' : 'text-slate-700'}>
            Deposit (40%):{' '}
            <strong className={isDark ? 'text-white' : 'text-slate-950'}>
              {formatCurrency(initialDeposit)}
            </strong>
          </span>
          <span aria-hidden="true" className={isDark ? 'text-slate-600' : 'text-slate-300'}>
            ·
          </span>
          <span className={isDark ? 'text-slate-300' : 'text-slate-700'}>
            Balance (60%):{' '}
            <strong className={isDark ? 'text-white' : 'text-slate-950'}>
              {formatCurrency(remainingBalance)}
            </strong>
          </span>
        </div>
      </div>
    );
  }

  if (variant === 'detailed') {
    return (
      <div
        className={`rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3.5 shadow-2xs ${
          isSold ? 'opacity-80' : ''
        } ${className}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="inline-block text-[10px] font-mono font-extrabold uppercase tracking-widest text-amber-800 bg-amber-100 border border-amber-200 px-2 py-0.5 rounded-md">
              Flexible Payment Options
            </span>
            <h4 className="font-display text-sm sm:text-base font-bold text-slate-950 mt-1.5">
              40% Initial Deposit Available
            </h4>
          </div>
          <span className="text-[11px] font-mono font-semibold text-slate-600 bg-slate-100 border border-slate-200 px-2.5 py-1 rounded-lg">
            Outright Purchase Preserved
          </span>
        </div>

        <p className="text-xs sm:text-[13px] text-slate-700 leading-relaxed">
          Pay 40% upfront and drive away after approval and documentation. Flexible instalment options available. Customers may also purchase outright at the full listed selling price.
        </p>

        {/* Automatic Calculation Breakdown */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3">
            <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500 block">
              Selling Price (100%)
            </span>
            <span className="font-mono text-sm font-bold text-slate-900 tabular-nums mt-0.5 block">
              {formatCurrency(sellingPrice)}
            </span>
          </div>

          <div className="rounded-xl bg-slate-950 border border-slate-800 p-3">
            <span className="text-[10px] font-mono uppercase tracking-wider text-amber-400 block">
              Initial Deposit (40%)
            </span>
            <span className="font-mono text-base font-extrabold text-white tabular-nums mt-0.5 block">
              {formatCurrency(initialDeposit)}
            </span>
          </div>

          <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3">
            <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500 block">
              Remaining Balance (60%)
            </span>
            <span className="font-mono text-sm font-extrabold text-slate-950 tabular-nums mt-0.5 block">
              {formatCurrency(remainingBalance)}
            </span>
          </div>
        </div>

        <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-3 space-y-1.5 text-[11px] leading-relaxed text-slate-600">
          <p>
            After paying the initial 40%, completing the required documentation and receiving dealership approval, customers can take possession of the vehicle while the remaining 60% balance is paid through an agreed instalment arrangement.
          </p>
          <p className="text-slate-700 font-semibold">
            Final instalment terms and applicable charges are subject to dealership approval. Interest and additional charges may apply.
          </p>
        </div>
      </div>
    );
  }

  // Default: 'card' compact notice directly beneath vehicle selling price
  const isDark = theme === 'dark';

  return (
    <div
      className={`mt-3 rounded-xl border p-3 space-y-2 ${
        isDark
          ? 'bg-slate-900/90 border-slate-800 text-slate-200'
          : 'bg-slate-50 border-slate-200/90 text-slate-700'
      } ${isSold ? 'opacity-75' : ''} ${className}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span
          className={`text-[11px] font-extrabold tracking-tight ${
            isDark ? 'text-amber-400' : 'text-slate-950'
          }`}
        >
          40% Initial Deposit Available
        </span>
        <span
          className={`text-[10px] font-mono font-semibold ${
            isDark ? 'text-slate-400' : 'text-slate-500'
          }`}
        >
          or Outright Pay
        </span>
      </div>

      <p
        className={`text-[11px] leading-snug ${
          isDark ? 'text-slate-300' : 'text-slate-600'
        }`}
      >
        Pay 40% upfront and drive away after approval and documentation. Flexible instalment options available.
      </p>

      <div
        className={`grid grid-cols-2 gap-2 pt-2 border-t ${
          isDark ? 'border-slate-800' : 'border-slate-200/80'
        }`}
      >
        <div>
          <span
            className={`text-[9px] font-mono uppercase tracking-wider block ${
              isDark ? 'text-amber-400/90' : 'text-amber-800 font-bold'
            }`}
          >
            Initial Deposit (40%)
          </span>
          <span
            className={`font-mono text-xs font-extrabold tabular-nums block mt-0.5 ${
              isDark ? 'text-white' : 'text-slate-950'
            }`}
          >
            {formatCurrency(initialDeposit)}
          </span>
        </div>

        <div className="text-right">
          <span
            className={`text-[9px] font-mono uppercase tracking-wider block ${
              isDark ? 'text-slate-400' : 'text-slate-500 font-bold'
            }`}
          >
            Remaining Balance (60%)
          </span>
          <span
            className={`font-mono text-xs font-extrabold tabular-nums block mt-0.5 ${
              isDark ? 'text-slate-100' : 'text-slate-900'
            }`}
          >
            {formatCurrency(remainingBalance)}
          </span>
        </div>
      </div>

      <p
        className={`text-[10px] leading-snug pt-1 border-t ${
          isDark ? 'border-slate-800/80 text-slate-400' : 'border-slate-200/60 text-slate-500'
        }`}
      >
        Final instalment terms and applicable charges are subject to dealership approval. Interest and additional charges may apply.
      </p>
    </div>
  );
}
