import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { registerExecutionReviewHost, settleExecutionReview, type ExecutionReview } from './confirmExecution';
import { useDialogFocus } from './useDialogFocus';
import { Icon } from './ui-common';

function ExecutionReviewDialog({ review, onDone }: { review: ExecutionReview; onDone: (value: boolean) => void }) {
  const dialogRef = useDialogFocus(() => onDone(false), false, { initialFocusSelector: '[data-review-cancel="true"]' });
  return createPortal(<div className="modal-backdrop" data-execution-review="true"><section ref={dialogRef} tabIndex={-1} className="robot-modal execution-review-dialog" role="dialog" aria-modal="true" aria-labelledby="execution-review-title">
    <div className="modal-heading"><div><h2 id="execution-review-title"><Icon name="shield"/> {review.header}</h2>
      {review.accountLabel&&<p className="hint">{review.accountLabel}</p>}
      {review.deadlineLabel&&<p className="hint">{review.deadlineLabel}</p>}
    </div></div>
    <div className="modal-body">
      <ul className="execution-review-rows">
        {review.rows.map(row => <li key={row.key}>
          <strong>{row.symbol}</strong> · {row.environmentLabel} · {row.amountLabel} · {row.startLabel}
          <span className="hint"> · {row.exitLabel}{row.repeatLabel?` · ${row.repeatLabel}`:''}{row.fallbackLabel?` · ${row.fallbackLabel}`:''}</span>
        </li>)}
      </ul>
      {review.summary&&<p><strong>{review.summary}</strong></p>}
      <p className="hint">Los porcentajes se calculan al ejecutar y no se suman como USDT.</p>
    </div>
    <div className="modal-footer">
      <button type="button" className="button secondary" data-review-cancel="true" onClick={() => onDone(false)}>Volver</button>
      <button type="button" className="button danger" onClick={() => onDone(true)}>Confirmar activación</button>
    </div>
  </section></div>, document.body);
}

export function ExecutionReviewHost() {
  const [review, setReview] = useState<ExecutionReview>();
  useEffect(() => {
    registerExecutionReviewHost(true);
    const onEvent = (event: Event) => setReview((event as CustomEvent<ExecutionReview>).detail);
    window.addEventListener('spot-execution-review', onEvent);
    return () => {
      window.removeEventListener('spot-execution-review', onEvent);
      setReview(undefined);
      registerExecutionReviewHost(false);
    };
  }, []);
  if (!review) return null;
  return <ExecutionReviewDialog review={review} onDone={value => {
    setReview(undefined);
    settleExecutionReview(value);
  }}/>;
}
