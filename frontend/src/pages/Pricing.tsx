import React from 'react';
import { Link } from 'react-router-dom';
import { Tag } from '../components/ui-v2';

/**
 * Public pricing page (MAN-61) — limits-only tier ladder. Growth and Scale are the
 * same product; the only difference is the ceiling. The design solves the
 * "identical tiers" problem with a difference-first table (the 5 caps + one
 * all-modules row), stacking into per-tier cards below md. NGN, pine accent (v2 look).
 */

interface Tier {
  name: 'growth' | 'scale' | 'enterprise';
  displayName: string;
  price: string;
  popular?: boolean;
  cta: string;
  ctaLink: string;
  external?: boolean; // ctaLink is a mailto/external URL, not an in-app route
}

const TIERS: Tier[] = [
  { name: 'growth', displayName: 'Growth', price: '₦10,000', popular: true, cta: 'Start with Growth', ctaLink: '/register?plan=growth' },
  { name: 'scale', displayName: 'Scale', price: '₦20,000', cta: 'Start with Scale', ctaLink: '/register?plan=scale' },
  // Enterprise is a sales conversation, not self-serve checkout — contact, don't route to register.
  { name: 'enterprise', displayName: 'Enterprise', price: "Let's talk", cta: 'Contact us', ctaLink: 'mailto:sales@codadmin.app', external: true },
];

function TierCta({ tier, className = '' }: { tier: Tier; className?: string }) {
  const cls = `btn prcta ${tier.popular ? 'pri' : ''} ${className}`.trim();
  return tier.external
    ? <a href={tier.ctaLink} className={cls}>{tier.cta}</a>
    : <Link to={tier.ctaLink} className={cls}>{tier.cta}</Link>;
}

// Rows are ONLY the things that differ between tiers, plus the "everything included" row.
const CAP_ROWS: { label: string; values: Record<Tier['name'], string> }[] = [
  { label: 'Orders / month', values: { growth: '5,000', scale: 'Unlimited', enterprise: 'Unlimited' } },
  { label: 'Staff accounts', values: { growth: '10', scale: 'Unlimited', enterprise: 'Unlimited' } },
  { label: 'Products', values: { growth: '5', scale: 'Unlimited', enterprise: 'Unlimited' } },
  { label: 'Delivery agents', values: { growth: '10', scale: 'Unlimited', enterprise: 'Unlimited' } },
  { label: 'Checkout forms', values: { growth: '5', scale: 'Unlimited', enterprise: 'Unlimited' } },
];

const INCLUDED_MODULES =
  'Orders & COD · CRM · Inventory · Delivery agents + app · Cart recovery · Paystack + COD · ' +
  'Email + SMS alerts · Finance & accounting · Reps & commissions · Workflows · Bulk WhatsApp + SMS · ' +
  'Meta pixel / CAPI · API access · Advanced reports + CSV · Priority support';

export function Pricing() {
  return (
    <div className="v2 pricing">
      {/* Nav */}
      <nav className="prnav">
        <div className="prwrap prnavin">
          <span className="prbrand">CodAdmin</span>
          <div className="prnavlinks">
            <Link to="/login" className="prlogin">Log in</Link>
            <Link to="/register?plan=growth" className="btn pri">Get started</Link>
          </div>
        </div>
      </nav>

      {/* Hero */}
      <header className="prwrap prhero">
        <h1>One toolkit. Pick your ceiling.</h1>
        <p>
          Growth and Scale are the same product with every feature. The only difference is how high you can go.
        </p>
      </header>

      {/* Difference-first table (md+) */}
      <section className="prwrap prsec">
        <div className="card prtable">
          <table>
            <thead>
              <tr>
                <th scope="col" className="prlead"><span className="sr-only">Plan limits</span></th>
                {TIERS.map((t) => (
                  <th key={t.name} scope="col">
                    <div className="prname">
                      <b>{t.displayName}</b>
                      {t.popular && <Tag tone="ok">Most popular</Tag>}
                    </div>
                    <div className="prprice num">
                      {t.price}
                      {t.name !== 'enterprise' && <span>/mo</span>}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {CAP_ROWS.map((row) => (
                <tr key={row.label}>
                  <th scope="row">{row.label}</th>
                  <td className="prkey">{row.values.growth}</td>
                  <td>{row.values.scale}</td>
                  <td>{row.values.enterprise}</td>
                </tr>
              ))}
              <tr>
                <th scope="row">
                  All feature modules
                  <small>CRM, accounting, workflows, marketing, API…</small>
                </th>
                <td className="prkey">Included</td>
                <td className="prkey">Included</td>
                <td className="prkey">Included</td>
              </tr>
              <tr>
                <th scope="row">Custom integrations · manager · SLA</th>
                <td className="mut">—</td>
                <td className="mut">—</td>
                <td className="prkey">Included</td>
              </tr>
              <tr className="prctarow">
                <td />
                {TIERS.map((t) => (
                  <td key={t.name}>
                    <TierCta tier={t} />
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>

        {/* Mobile: per-tier cards (no horizontal-scroll table) */}
        <div className="prcards">
          {TIERS.map((t) => (
            <div key={t.name} className={`card prcard ${t.popular ? 'pop' : ''}`}>
              <div className="prname">
                <b>{t.displayName}</b>
                {t.popular && <Tag tone="ok">Most popular</Tag>}
              </div>
              <div className="prprice num">
                {t.price}
                {t.name !== 'enterprise' && <span>/mo</span>}
              </div>
              <dl>
                {CAP_ROWS.map((row) => (
                  <div key={row.label}>
                    <dt>{row.label}</dt>
                    <dd>{row.values[t.name]}</dd>
                  </div>
                ))}
                <div>
                  <dt>All feature modules</dt>
                  <dd>Included</dd>
                </div>
              </dl>
              <TierCta tier={t} />
            </div>
          ))}
        </div>

        <p className="prnote">
          Not sure? If you do under ~5,000 orders a month, Growth is everything you need. Cross that line and Scale removes every ceiling.
        </p>
      </section>

      {/* Shared "everything included" strip */}
      <section className="prwrap prsec prlast">
        <div className="card prstrip">
          <b>Every plan includes the full toolkit</b>
          <p>{INCLUDED_MODULES}</p>
        </div>
      </section>
    </div>
  );
}
