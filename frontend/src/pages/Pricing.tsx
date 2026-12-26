import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { Check, Minus } from 'lucide-react';
import { Tag } from '../components/ui-v2';
import { FEATURE_ROWS, LIMIT_ROWS, PLANS, SALES_EMAIL, TERMS, TRIAL_DAYS, type PlanInfo, type PlanRow } from '../config/plans';
import { formatCurrency } from '../utils/format';

/**
 * Public pricing page (MAN-61, approved plan of 5 Dec 2026). A comparison table on a wide screen; one card for each
 * plan below 1100px, with the limits open and the features behind a click. Each paid plan starts the free trial.
 */

const GROUPS: { title: string; rows: PlanRow[] }[] = [
  { title: 'Limits', rows: LIMIT_ROWS },
  { title: 'Features', rows: FEATURE_ROWS },
];

function PlanCta({ plan }: { plan: PlanInfo }) {
  const cls = `btn prcta ${plan.recommended ? 'pri' : ''}`.trim();
  // Enterprise is a sales conversation, not self-serve signup
  return plan.priceNGN === null
    ? <a href={`mailto:${SALES_EMAIL}`} className={cls}>Contact sales</a>
    : <Link to={`/register?plan=${plan.name}`} className={cls} aria-label={`Start free trial of ${plan.displayName}`}>Start free trial</Link>;
}

function PlanHead({ plan }: { plan: PlanInfo }) {
  return (
    <>
      <div className="prname">
        <b>{plan.displayName}</b>
        {plan.recommended && <Tag tone="ok">Recommended</Tag>}
      </div>
      <div className="prprice num">
        {plan.priceNGN === null ? "Let's talk" : <>{formatCurrency(plan.priceNGN, 'NGN')}<span> a month</span></>}
      </div>
      <p className="prfor">{plan.bestFor}</p>
      <PlanCta plan={plan} />
    </>
  );
}

const RowLabel = ({ row }: { row: PlanRow }) => <>{row.label}{row.soon && <> <Tag>Coming soon</Tag></>}</>;

function Cell({ value }: { value: string | boolean }) {
  if (typeof value === 'string') return <>{value}</>;
  return value
    ? <><Check className="pryes" aria-hidden="true" /><span className="sr-only">Included</span></>
    : <><Minus className="prno" aria-hidden="true" /><span className="sr-only">Not included</span></>;
}

export function Pricing() {
  return (
    <div className="v2 pricing">
      <nav className="prnav">
        <div className="prwrap prnavin">
          <span className="prbrand">CodAdmin</span>
          <div className="prnavlinks">
            <Link to="/login" className="prlogin">Log in</Link>
            <Link to="/register?plan=growth" className="btn pri">Start free trial</Link>
          </div>
        </div>
      </nav>

      <header className="prwrap prhero">
        <h1>Try CodAdmin free for {TRIAL_DAYS} days</h1>
        <p>See who holds your cash, and which orders really paid. You get full access on every plan, and you do not need a card to start.</p>
      </header>

      <section className="prwrap prsec" aria-label="Plans">
        {/* Wide screens: one table */}
        <div className="card prtable">
          <table>
            <thead>
              <tr>
                <td className="prlead" />
                {PLANS.map((p) => <th key={p.name} scope="col" className={p.recommended ? 'prrec' : undefined}><PlanHead plan={p} /></th>)}
              </tr>
            </thead>
            <tbody>
              {GROUPS.map((g) => (
                <Fragment key={g.title}>
                  <tr className="prgroup"><th scope="colgroup" colSpan={PLANS.length + 1}>{g.title}</th></tr>
                  {g.rows.map((row) => (
                    <tr key={row.label}>
                      <th scope="row"><RowLabel row={row} /></th>
                      {PLANS.map((p, i) => <td key={p.name} className={p.recommended ? 'prrec' : undefined}><Cell value={row.cells[i]} /></td>)}
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>

        {/* Below 1100px: one card for each plan, no sideways scroll */}
        <div className="prcards">
          {PLANS.map((p, i) => (
            <div key={p.name} className={`card prcard${p.recommended ? ' pop' : ''}`}>
              <PlanHead plan={p} />
              <dl>
                {LIMIT_ROWS.map((row) => <div key={row.label}><dt>{row.label}</dt><dd>{row.cells[i]}</dd></div>)}
              </dl>
              <details>
                <summary>See all features</summary>
                <dl>
                  {FEATURE_ROWS.map((row) => <div key={row.label}><dt><RowLabel row={row} /></dt><dd><Cell value={row.cells[i]} /></dd></div>)}
                </dl>
              </details>
            </div>
          ))}
        </div>
      </section>

      <section className="prwrap prsec prlast" aria-label="Terms">
        <dl className="card prterms">
          {TERMS.map((t) => <div key={t.title}><dt>{t.title}</dt><dd>{t.text}</dd></div>)}
        </dl>
      </section>
    </div>
  );
}
