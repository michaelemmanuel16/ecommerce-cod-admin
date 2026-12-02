import React, { useId } from 'react';
import { Check } from 'lucide-react';
import { PublicCheckoutForm } from '../../services/public-orders.service';
import { cn } from '../../utils/cn';
import { formatMoney } from '../../utils/money';
import { packageSaving } from '../../lib/packagePricing';

/** The form's own colour at 8% as the selected row's background. Anything but a #rrggbb colour keeps the default tint. */
export const selectedTint = (color: string): string | undefined => (/^#[0-9a-f]{6}$/i.test(color) ? `${color}14` : undefined);

type ProductPackage = PublicCheckoutForm['packages'][number];

interface PackageSelectorProps {
  packages: ProductPackage[];
  selectedPackageId: number | null;
  currency: string;
  onSelectPackage: (packageId: number) => void;
  primaryColor?: string;
  accentColor?: string;
  textColor?: string;
  priceColor?: string;
}

export const PackageSelector: React.FC<PackageSelectorProps> = ({
  packages,
  selectedPackageId,
  currency,
  onSelectPackage,
  primaryColor,
  accentColor,
  textColor,
  priceColor,
}) => {
  const headingId = useId();
  // One gap for every row; wider when a row carries an edge tag, so the tag clears the row above.
  const anyEdgeTag = packages.some((p) => (p.showHighlight && p.highlightText) || p.isPopular);
  return (
    <div className="space-y-4">
      <h2 id={headingId} className="text-base font-medium text-[#14211F]" style={textColor ? { color: textColor } : undefined}>Choose your package</h2>
      <div role="radiogroup" aria-labelledby={headingId} className={cn('flex flex-col', anyEdgeTag ? 'gap-3.5' : 'gap-2')}>
        {packages.map((pkg) => {
          const isSelected = selectedPackageId === pkg.id;
          const { hasDiscount, saveLabel } = packageSaving(pkg, currency);
          // Custom highlight if enabled, otherwise "Most popular".
          const edgeTag = pkg.showHighlight && pkg.highlightText ? pkg.highlightText : pkg.isPopular ? 'Most popular' : null;
          return (
          <button
            key={pkg.id}
            type="button"
            role="radio"
            aria-checked={isSelected}
            onClick={() => onSelectPackage(pkg.id)}
            className={cn(
              'w-full min-h-[68px] px-3.5 py-2 rounded-[14px] border-2 transition-colors text-left relative flex items-center gap-3',
              isSelected
                ? 'border-[#0F5C55] bg-[#E3F1EE]'
                : 'border-[#E4EAE8] hover:border-[#86948F] bg-white'
            )}
            style={isSelected && primaryColor ? { borderColor: primaryColor, backgroundColor: selectedTint(primaryColor) } : undefined}
          >
            {edgeTag && (
              <span
                data-testid="package-edge-tag"
                className="absolute -top-2.5 left-[42px] px-2 py-0.5 bg-[#0F5C55] text-white text-xs font-medium rounded-md whitespace-nowrap"
                style={accentColor ? { backgroundColor: accentColor } : undefined}
              >
                {edgeTag}
              </span>
            )}

            {/* Radio indicator */}
            <div
              className={cn(
                'w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0',
                isSelected
                  ? 'border-[#0F5C55] bg-[#0F5C55]'
                  : 'border-[#86948F]'
              )}
              style={isSelected && primaryColor ? { borderColor: primaryColor, backgroundColor: primaryColor } : undefined}
            >
              {isSelected && (
                <Check className="w-3 h-3 text-white" />
              )}
            </div>

            {/* Name and quantity */}
            <div className="flex-1 min-w-0">
              <h3 className="font-medium text-[#14211F]" style={textColor ? { color: textColor } : undefined}>{pkg.name}</h3>
              <p className="text-sm text-[#4A5A57]">Qty {pkg.quantity}</p>
            </div>

            {/* Prices */}
            <div className="flex-none flex flex-col items-end text-right">
              {hasDiscount && (
                <p className="text-xs leading-[14px] text-[#4A5A57] line-through">
                  {formatMoney(pkg.originalPrice!, currency)}
                </p>
              )}
              <p
                className="text-base font-semibold leading-6 text-[#14211F]"
                style={priceColor ? { color: priceColor } : undefined}
              >
                {formatMoney(pkg.price, currency)}
              </p>
              {saveLabel && (
                <span className="mt-0.5 text-xs leading-4 text-[#4A5A57] font-medium" data-testid="package-saving">
                  {saveLabel}
                </span>
              )}
            </div>
          </button>
          );
        })}
      </div>
    </div>
  );
};
