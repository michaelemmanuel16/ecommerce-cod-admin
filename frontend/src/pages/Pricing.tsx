import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { Check, Minus } from 'lucide-react';
import { Tag } from '../components/ui-v2';
import { FEATURE_ROWS, LIMIT_ROWS, PLANS, SALES_EMAIL, TERMS, TRIAL_DAYS, type PlanInfo, type PlanRow } from '../config/plans';
import { formatCurrency } from '../utils/format';

/**
 * Public pricing page (MAN-61, approved plan of 5 Dec 2026). One comparison table on every screen size. On a
 * tablet the table scrolls sideways and the row names stay in view. On a phone it fits the screen: the plans are
 * stacked, and each row name sits above its four values (pricing.css). Each paid plan starts the free trial.
 *
 * The phone layout changes the CSS display of the table parts, and some browsers then stop reading them as a table
 * to a screen reader. The explicit roles keep it a table.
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
        {/* tabIndex: a keyboard user can scroll the table sideways too */}
        <div className="card prtable" role="region" aria-label="Compare plans" tabIndex={0}>
          <table role="table">
            <thead role="rowgroup">
              <tr role="row">
                <td role="cell" className="prlead" />
                {PLANS.map((p) => <th key={p.name} scope="col" role="columnheader" className={p.recommended ? 'prrec' : undefined}><PlanHead plan={p} /></th>)}
              </tr>
            </thead>
            <tbody role="rowgroup">
              {/* Phone only: the plan names stay above the values while the page scrolls. The column headers already name them. */}
              <tr className="prnames" aria-hidden="true">{PLANS.map((p) => <td key={p.name}>{p.displayName}</td>)}</tr>
              {GROUPS.map((g) => (
                <Fragment key={g.title}>
                  <tr role="row" className="prgroup"><th scope="colgroup" role="columnheader" colSpan={PLANS.length + 1}><span>{g.title}</span></th></tr>
                  {g.rows.map((row) => (
                    <tr key={row.label} role="row">
                      <th scope="row" role="rowheader"><RowLabel row={row} /></th>
                      {PLANS.map((p, i) => <td key={p.name} role="cell" className={p.recommended ? 'prrec' : undefined}><Cell value={row.cells[i]} /></td>)}
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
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
