import {
  checkStop,
  formatPrice,
  JOURNAL,
  stopPctOf,
  toBinanceSymbol,
  TRADE_TAGS,
  validateTradeInput,
  type Confidence,
  type TradeInput,
  type TradeMode,
  type TradeSide,
  type TradeView,
} from '@scalphelper/shared';
import { useEffect, useId, useState } from 'react';
import type { TradeDraft } from '../journalPage';
import { useWatchlistStore } from '../stores/watchlistStore';

const MODE_KEY = 'scalphelper.journal.mode';
/** The user's own earlier tags offered next to the built-in ones. */
const OWN_TAGS = 12;

const lastMode = (): TradeMode => {
  try {
    return window.localStorage.getItem(MODE_KEY) === 'real' ? 'real' : 'paper';
  } catch {
    return 'paper';
  }
};
const keepMode = (mode: TradeMode) => {
  try {
    window.localStorage.setItem(MODE_KEY, mode);
  } catch {
    // Not kept where the browser refuses storage.
  }
};

interface Props {
  draft: TradeDraft;
  /** Tags of earlier trades, most recent first. */
  usedTags: string[];
  onLog(trade: TradeInput): Promise<TradeView>;
  onClose(): void;
}

function Choice<const T extends string | number>({ label, options, value, onPick }: { label: string; options: { value: T; text: string; className?: string }[]; value: T | null; onPick(value: T): void }) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label} className="trade-choice">
      {options.map((o) => (
        <label key={o.value} className={`trade-option${value === o.value ? ' picked' : ''}${o.className ? ` ${o.className}` : ''}`}>
          <input type="radio" name={name} checked={value === o.value} onChange={() => onPick(o.value)} />
          {o.text}
        </label>
      ))}
    </div>
  );
}

/**
 * Logs one trade: Enter saves. Time and entry price are the server's at that moment; what is typed
 * here cannot be changed after it. No order is placed anywhere.
 */
export function TradeForm({ draft, usedTags, onLog, onClose }: Props) {
  const titleId = useId();
  /** One id per opened form: a save sent twice is one trade. */
  const [id] = useState(() => crypto.randomUUID());
  const symbol = useWatchlistStore((s) => s.symbols[draft.symbol]);
  const price = useWatchlistStore((s) => s.rows[draft.symbol]?.price ?? null);
  const decimals = symbol?.priceDecimals ?? 4;
  const [mode, setMode] = useState<TradeMode>(lastMode);
  const [side, setSide] = useState<TradeSide | null>(draft.side ?? null);
  const [stop, setStop] = useState(draft.stop === undefined ? '' : draft.stop.toFixed(decimals));
  const [target, setTarget] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [ownTag, setOwnTag] = useState('');
  const [note, setNote] = useState('');
  const [confidence, setConfidence] = useState<Confidence | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const offered = [...TRADE_TAGS, ...usedTags.filter((t) => !TRADE_TAGS.some((b) => b.toLowerCase() === t.toLowerCase())).slice(0, OWN_TAGS)];
  const toggle = (tag: string) => setTags((now) => (now.includes(tag) ? now.filter((t) => t !== tag) : [...now, tag]));

  const stopValue = Number(stop);
  const targetValue = target.trim() === '' ? null : Number(target);
  const typed = side !== null && price !== null && stop.trim() !== '' && stopValue > 0 && (targetValue === null || targetValue > 0);
  const problem = typed ? checkStop(side, price, stopValue, targetValue) : null;
  const distance = typed && !problem ? `stop ${stopPctOf(side, price, stopValue).toFixed(2)} % away${targetValue === null ? '' : `, target ${Math.abs((targetValue / price - 1) * 100).toFixed(2)} %`}` : null;

  const save = async () => {
    if (busy) return;
    if (side === null) return setError('Pick Long or Short');
    const checked = validateTradeInput({
      id,
      symbol: draft.symbol,
      side,
      mode,
      stop: stop.trim() === '' ? undefined : stopValue,
      target: targetValue,
      tags: [...tags, ownTag],
      note,
      confidence,
      ...(draft.alertSeq !== undefined ? { alertSeq: draft.alertSeq } : {}),
    });
    if (!checked.ok) return setError(checked.error);
    setBusy(true);
    setError(null);
    try {
      await onLog(checked.value);
      keepMode(mode);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="dialog trade-form">
        <form
          className="dialog-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          onKeyDown={(e) => {
            // Enter saves from every field; on a button it presses the button.
            if (e.key !== 'Enter' || (e.target as HTMLElement).tagName === 'BUTTON') return;
            e.preventDefault();
            void save();
          }}
        >
          <h2 id={titleId}>
            Log trade · {toBinanceSymbol(draft.symbol)} <span className="trade-price">{formatPrice(price, decimals)}</span>
          </h2>
          <div className="trade-line">
            <Choice label="Real or paper" options={[{ value: 'paper', text: 'Paper' }, { value: 'real', text: 'Real' }]} value={mode} onPick={(v) => setMode(v)} />
            <Choice
              label="Side"
              options={[{ value: 'long', text: 'Long', className: 'long' }, { value: 'short', text: 'Short', className: 'short' }]}
              value={side}
              onPick={(v) => setSide(v)}
            />
          </div>
          <div className="trade-line">
            <label>
              Stop <input type="text" inputMode="decimal" aria-label="Stop" autoFocus={draft.stop === undefined} value={stop} onChange={(e) => setStop(e.target.value)} />
            </label>
            <label>
              Target <input type="text" inputMode="decimal" aria-label="Target" placeholder="none" value={target} onChange={(e) => setTarget(e.target.value)} />
            </label>
          </div>
          <p className={problem ? 'dialog-error' : 'muted trade-distance'}>{problem ?? distance ?? `The stop is at least ${JOURNAL.minStopPct} % from the price.`}</p>
          <fieldset className="trade-tags">
            <legend>Reason</legend>
            {offered.map((tag, i) => (
              <label key={tag} className={`trade-option${tags.includes(tag) ? ' picked' : ''}`}>
                <input type="checkbox" autoFocus={draft.stop !== undefined && i === 0} checked={tags.includes(tag)} onChange={() => toggle(tag)} />
                {tag}
              </label>
            ))}
            <input type="text" aria-label="Another tag" placeholder="another tag" maxLength={JOURNAL.tagLength} value={ownTag} onChange={(e) => setOwnTag(e.target.value)} />
          </fieldset>
          <input type="text" aria-label="Note" placeholder="Short note" maxLength={JOURNAL.noteLength} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="trade-line">
            <span>Confidence</span>
            <Choice label="Confidence" options={([1, 2, 3] as const).map((value) => ({ value, text: String(value) }))} value={confidence} onPick={(v) => setConfidence(v)} />
          </div>
          {error && (
            <p role="alert" className="dialog-error">
              {error}
            </p>
          )}
          <div className="dialog-actions">
            <span className="muted">Locked once saved. No order is placed.</span>
            <span className="spacer" />
            <button type="button" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
