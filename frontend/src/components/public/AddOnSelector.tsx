import React, { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { PublicCheckoutForm } from '../../services/public-orders.service';
import { cn } from '../../utils/cn';
import { formatMoney } from '../../utils/money';
import { selectedTint } from './PackageSelector';
import { addonSaving } from '../../lib/packagePricing';

type Upsell = PublicCheckoutForm['upsells'][number];

interface AddOnSelectorProps {
  upsells: Upsell[];
  selectedAddons: Set<number>;
  currency: string;
  onToggleAddon: (addonId: number) => void;
  priceColor?: string;
  primaryColor?: string;
}

export const AddOnSelector: React.FC<AddOnSelectorProps> = ({
  upsells,
  selectedAddons,
  currency,
  onToggleAddon,
  priceColor,
  primaryColor,
}) => {
  const hasExpandableContent = (addon: Upsell) => {
    return !!(addon.description || addon.imageUrl);
  };

  // Start collapsed by default
  const [expandedAddons, setExpandedAddons] = useState<Set<number>>(
    () => new Set()
  );

  const toggleExpand = (addonId: number) => {
    const newExpanded = new Set(expandedAddons);
    if (expandedAddons.has(addonId)) {
      newExpanded.delete(addonId);
    } else {
      newExpanded.add(addonId);
    }
    setExpandedAddons(newExpanded);
  };

  if (upsells.length === 0) return null;

  return (
    <div className="space-y-4">
      <h2 className="text-base font-medium text-[#14211F]">
        Add-ons <span className="text-[#4A5A57] font-normal">(Optional)</span>
      </h2>
      <div className="space-y-2">
        {upsells.map((addon) => {
          const isSelected = selectedAddons.has(addon.id);
          const isExpanded = expandedAddons.has(addon.id);
          const expandable = hasExpandableContent(addon);
          const qty = addon.items?.quantity ?? 1;
          const { hasDiscount, offLabel } = addonSaving(addon, currency);

          return (
            <div
              key={addon.id}
              className={cn(
                'rounded-[14px] border-2 transition-colors overflow-hidden',
                isSelected
                  ? 'border-[#0F5C55] bg-[#E3F1EE]'
                  : 'border-[#E4EAE8] bg-white'
              )}
              style={isSelected && primaryColor ? { borderColor: primaryColor, backgroundColor: selectedTint(primaryColor) } : undefined}
            >
              <div className="min-h-[52px] px-3.5 py-2 flex items-center justify-between">
                {/* Checkbox — only toggles selection */}
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={isSelected}
                  aria-label={`Add ${addon.name}`}
                  onClick={() => onToggleAddon(addon.id)}
                  className={cn(
                    'w-5 h-5 rounded-md border-2 flex items-center justify-center flex-shrink-0',
                    isSelected
                      ? 'bg-[#0F5C55] border-[#0F5C55]'
                      : 'border-[#86948F]'
                  )}
                  style={isSelected && primaryColor ? { borderColor: primaryColor, backgroundColor: primaryColor } : undefined}
                >
                  {isSelected && (
                    <svg
                      className="w-3 h-3 text-white"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={3}
                        d="M5 13l4 4L19 7"
                      />
                    </svg>
                  )}
                </button>

                {/* Clickable row area — toggles expand */}
                <div
                  className={cn(
                    'flex-1 flex items-center justify-between ml-3',
                    expandable && 'cursor-pointer'
                  )}
                  onClick={() => expandable && toggleExpand(addon.id)}
                >
                  <div>
                    <h3 className="font-medium text-[#14211F]">
                      {addon.name}
                      {addon.isPopular && (
                        <span className="ml-2 px-2 py-0.5 bg-[#14211F] text-white text-xs font-medium rounded-md align-middle">Popular</span>
                      )}
                    </h3>
                    {qty > 1 && (
                      <p className="text-sm text-[#4A5A57]">Qty {qty}</p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 ml-4">
                    <div className="flex flex-col items-end text-right">
                      {hasDiscount && (
                        <p className="text-xs leading-[14px] text-[#4A5A57] line-through" data-testid="addon-original-price">
                          {formatMoney(addon.originalPrice!, currency)}
                        </p>
                      )}
                      <p className="text-base font-semibold text-[#14211F]" style={priceColor ? { color: priceColor } : undefined}>
                        {formatMoney(addon.price, currency)}
                      </p>
                      {offLabel && (
                        <span className="mt-0.5 text-xs leading-4 text-[#4A5A57] font-medium" data-testid="addon-saving">
                          {offLabel}
                        </span>
                      )}
                    </div>
                    {expandable && (
                      <ChevronDown
                        className={cn(
                          'w-5 h-5 text-[#4A5A57] transition-transform',
                          isExpanded && 'rotate-180'
                        )}
                      />
                    )}
                  </div>
                </div>
              </div>

              {/* Expanded content */}
              {isExpanded && expandable && (
                <div className="px-3.5 pb-4 border-t border-[#E4EAE8]">
                  <div className={cn(
                    'mt-4',
                    addon.imageUrl && addon.description
                      ? 'flex items-start gap-4'
                      : 'space-y-3'
                  )}>
                    {addon.imageUrl && (
                      <div className={cn(
                        addon.description ? 'w-20 flex-shrink-0' : 'flex justify-center'
                      )}>
                        <img
                          src={addon.imageUrl}
                          alt={addon.name}
                          className="w-full h-auto max-h-32 rounded-[10px] border border-[#E4EAE8] object-contain"
                          loading="lazy"
                        />
                      </div>
                    )}
                    {addon.description && (
                      <div className="text-sm text-[#4A5A57] whitespace-pre-wrap flex-1">
                        {addon.description}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
