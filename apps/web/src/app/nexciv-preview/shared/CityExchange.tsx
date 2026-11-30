'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { JOIN_CITY } from '../../../lib/site-routes';
import { NEXCIV_EXCHANGE_NAME } from '../../../lib/city-movement';
import { EXCHANGE_ASSETS, EXCHANGE_GROUP_IDS, EXCHANGE_GROUPS, EXCHANGE_SYMBOLS_BY_GROUP, type ExchangeGroup, type ExchangeSymbol } from '../../../lib/shared-pilot-exchange-assets';
import type { Candle, ExchangeMarket } from '../../../lib/shared-pilot-exchange-market';
import type { ExchangeAction, ExchangeReceipt, ExchangeTrade, ExchangeView } from '../../../lib/shared-pilot-exchange';
import type { SharedPilotProfile } from '../../../lib/shared-pilot-profiles';
import { CityGlyph } from '../CityGlyph';
import { ResidentPortrait } from './ResidentPortrait';
import styles from './exchange.module.css';

const api = '/api/nexciv-preview/shared';
const time = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const stamp = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const smallPrice = new Intl.NumberFormat('en-US', { maximumFractionDigits: 5, minimumFractionDigits: 2 });
const price = (value: number) => (value < 10 ? smallPrice : number).format(value);
const money = (cents: number) => number.format(cents / 100) + ' 券';
const actionText = { buy: '买入', sell: '卖出', hold: '观望' };
const chartChange = (bars: Candle[]) => {
  const last = bars.at(-1);
  return last && bars[0] ? (last.close / bars[0].close - 1) * 100 : null;
};
const changeText = (change: number) => (change > 0 ? '+' : '') + change.toFixed(2) + '%';
type Tab = 'review' | 'positions' | 'fund';
type Policy = NonNullable<ExchangeView['account']>['policy'];
type Transfer = Extract<ExchangeAction, { action: 'exchangeTransfer' }>;
const assetMarks: Record<ExchangeSymbol, string> = {
  BTC: '₿', ETH: '◆', SOL: '≋', BNB: '❖', XRP: '×', DOGE: 'Ð', ADA: 'A', LINK: '⬡',
  AAPLX: 'A', NVDAX: 'NV', TSLAX: 'T', SPYX: 'S&P', QQQX: '100',
};

function AssetMark({ symbol }: { symbol: ExchangeSymbol }) {
  return <span aria-hidden="true" className={styles.assetMark} data-symbol={symbol}>{assetMarks[symbol]}</span>;
}

function assetOptions(symbols: readonly ExchangeSymbol[]) {
  return symbols.map(symbol => {
    const { ticker, name } = EXCHANGE_ASSETS[symbol];
    return <option value={symbol} key={symbol}>{ticker === name ? ticker : ticker + ' · ' + name}</option>;
  });
}

function MarketList({ group, market, onOpen, symbol: active }: {
  group: ExchangeGroup; market?: ExchangeMarket; onOpen: (symbol: ExchangeSymbol) => void; symbol: ExchangeSymbol | null;
}) {
  return <div className={styles.marketList}>
    <div className={styles.listColumns} aria-hidden="true"><span>标的</span><span>收盘价 / 涨跌</span></div>
    <ul className={styles.marketRows} aria-label={EXCHANGE_GROUPS[group] + '列表'}>
      {EXCHANGE_SYMBOLS_BY_GROUP[group].map(symbol => {
        const asset = EXCHANGE_ASSETS[symbol];
        const bars = market?.bars[symbol] ?? [];
        const quote = bars.at(-1);
        const change = chartChange(bars);
        const stale = market?.statuses[symbol] === 'stale';
        return <li key={symbol}>
          <button type="button" className={styles.marketRow} aria-pressed={symbol === active} onClick={() => onOpen(symbol)}>
            <span className={styles.instrument}><AssetMark symbol={symbol} />
              <span><strong>{asset.ticker}</strong><small>{asset.name === asset.ticker ? asset.currency : asset.name}</small></span>
            </span>
            <span className={styles.listPrice}>
              <strong>{quote ? price(quote.close) : '—'}</strong>
              <small data-direction={change === null || change === 0 ? undefined : change > 0 ? 'up' : 'down'}>
                {stale && <i className={styles.delayed} role="img" title="行情延迟" aria-label="行情延迟" />}
                {change === null ? '等待行情' : changeText(change)}
              </small>
            </span>
          </button>
        </li>;
      })}
    </ul>
  </div>;
}

function MarketChart({ bars, trades, selected, onSelect }: {
  bars: Candle[]; trades: ExchangeTrade[]; selected?: ExchangeTrade; onSelect: (trade: ExchangeTrade) => void;
}) {
  if (!bars.length) return <div className={styles.emptyChart}>等待行情</div>;
  const max = Math.max(...bars.map(bar => bar.high));
  const min = Math.min(...bars.map(bar => bar.low));
  const spread = Math.max(max - min, max * .0001);
  const spacing = 510 / bars.length;
  const x = (index: number) => 10 + (index + .5) * spacing;
  const y = (price: number) => 20 + (max - price) * 190 / spread;
  const points = [...new Set([0, Math.floor((bars.length - 1) / 3), Math.floor((bars.length - 1) * 2 / 3), bars.length - 1])];
  return <div className={styles.chart}>
    <svg viewBox="0 0 600 244" role="group" aria-label="价格 K 线与本人成交点">
      {[0, 1, 2, 3, 4].map(i => <g key={i}>
        <line x1="10" x2="521" y1={20 + i * 47.5} y2={20 + i * 47.5} className={styles.chartRule} />
        <text x="590" y={24 + i * 47.5} textAnchor="end">{price(max - i * spread / 4)}</text>
      </g>)}
      {points.map(i => <g key={i}>
        <line x1={x(i)} x2={x(i)} y1="20" y2="210" className={styles.chartRule} />
        <text x={Math.min(514, Math.max(21, x(i)))} y="232" textAnchor="middle">{time.format(bars[i]!.at)}</text>
      </g>)}
      {bars.map((bar, index) => <g key={bar.at} data-direction={bar.close >= bar.open ? 'up' : 'down'} className={styles.candle}>
        <line x1={x(index)} x2={x(index)} y1={y(bar.high)} y2={y(bar.low)} />
        <rect x={x(index) - spacing * .27} y={Math.min(y(bar.open), y(bar.close))}
          width={spacing * .54} height={Math.max(1.6, Math.abs(y(bar.open) - y(bar.close)))} />
      </g>)}
      {trades.flatMap(trade => {
        const index = bars.findIndex(bar => bar.at === trade.fillQuoteAt);
        if (index < 0) return [];
        const position = Math.max(16, Math.min(212, y(trade.fillPrice)));
        return [<g key={trade.id} role="button" tabIndex={0} className={styles.chartMarker} data-selected={trade.id === selected?.id}
          aria-label={time.format(trade.fillAt) + ' ' + actionText[trade.side] + '复盘'} onClick={() => onSelect(trade)}
          onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(trade); } }}>
          <circle cx={x(index)} cy={position} r="9" />
          <text x={x(index)} y={position + 3} textAnchor="middle">{trade.side === 'buy' ? '买' : '卖'}</text>
        </g>];
      })}
    </svg>
  </div>;
}

function TradeReview({ trade }: { trade: ExchangeTrade }) {
  const { currency } = EXCHANGE_ASSETS[trade.symbol];
  return <dl className={styles.recap}>
    <div><dt>当时看到</dt><dd>{stamp.format(trade.observedAt)} 的参考价 {price(trade.quotePrice)} {currency}。生活余额 {trade.lifeTickets} 券，交易可用 {money(trade.cashCents)}，持仓市值 {money(trade.positionCents)}。</dd></div>
    <div><dt>Agent 的决定</dt><dd>{trade.reason}</dd></div>
    <div><dt>实际成交</dt><dd>{price(trade.fillPrice)} {currency} · 成交额 {money(trade.grossCents)} · 手续费 {money(trade.feeCents)}
      {trade.pnlCents !== undefined && <> · 已实现盈亏 <b data-direction={trade.pnlCents >= 0 ? 'up' : 'down'}>{trade.pnlCents > 0 ? '+' : ''}{money(trade.pnlCents)}</b></>}</dd></div>
  </dl>;
}

export function CityExchange({ profile, onClose }: { profile?: SharedPilotProfile; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const transfer = useRef<Transfer | undefined>(undefined);
  const requestPending = useRef(false);
  const mutation = useRef(0);
  const [state, setState] = useState<ExchangeView>();
  const [failure, setFailure] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [disconnected, setDisconnected] = useState(false);
  const [symbol, setSymbol] = useState<ExchangeSymbol | null>(null);
  const [group, setGroup] = useState<ExchangeGroup>('crypto');
  const [tab, setTab] = useState<Tab>('review');
  const [selected, setSelected] = useState<ExchangeTrade>();
  const [earlier, setEarlier] = useState<{ trades: ExchangeTrade[]; cursor: number | null }>();
  const [editPolicy, setEditPolicy] = useState<Policy>();
  const [pendingAction, setPendingAction] = useState<ExchangeAction['action']>();
  const submitting = pendingAction !== undefined;
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    heading.current?.focus({ preventScroll: true });
    return () => element.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const version = mutation.current;
      try {
        const response = await fetch(api + '?exchange=1', { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error('交易所暂时无法连接。');
        const next: ExchangeView = await response.json();
        if (!controller.signal.aborted && version === mutation.current) {
          setState(next);
          setDisconnected(false);
        }
      } catch {
        if (!controller.signal.aborted && version === mutation.current) setDisconnected(true);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, document.hidden ? 12_000 : 3500);
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, []);

  const account = state?.account;
  const asset = symbol ? EXCHANGE_ASSETS[symbol] : null;
  const status = symbol ? state?.market.statuses[symbol] : undefined;
  const liveBars = symbol ? state?.market.bars[symbol] ?? [] : [];
  const archived = Boolean(selected?.context.length && !liveBars.some(bar => bar.at === selected.fillQuoteAt));
  const bars = archived && selected ? selected.context : liveBars;
  const quote = bars.at(-1);
  const change = chartChange(bars);
  const trades = account ? [...new Map([...account.trades, ...(earlier?.trades ?? [])].map(trade => [trade.id, trade])).values()] : [];
  const before = earlier ? earlier.cursor : account?.nextBefore;
  const providerLabel = state?.market.source === 'demo' ? '模拟行情 · DEMO' : (asset?.group ?? group) === 'crypto' ? '币安现货' : 'Kraken xStocks';
  const marketLabel = disconnected ? '交易所连接中断' : !state ? '读取行情' : state.sourceMismatch ? '存档行情来源不同'
    : providerLabel + (status === 'stale' ? ' · 行情延迟' : status === 'loading' ? ' · 等待行情' : '');
  function chooseSymbol(next: ExchangeSymbol) {
    setGroup(EXCHANGE_ASSETS[next].group);
    setSymbol(next);
    setSelected(undefined);
  }
  function chooseTrade(trade: ExchangeTrade) {
    chooseSymbol(trade.symbol);
    setSelected(trade);
    setTab('review');
  }
  async function send(command: ExchangeAction) {
    if (requestPending.current) return false;
    requestPending.current = true;
    setPendingAction(command.action);
    setFailure('');
    setConfirmation('');
    try {
      const response = await fetch(api + '?profile=1', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command) });
      const result = await response.json() as Partial<ExchangeReceipt> & { error?: string };
      if (!response.ok) {
        if (command.action === 'exchangeTransfer' && response.status < 500) transfer.current = undefined;
        throw new Error(result.error ?? '更新失败。');
      }
      if (!result.accepted || !result.account) throw new Error('交易账户未返回确认，请重试。');
      const confirmed = result.account;
      mutation.current++;
      setState(current => current?.account ? { ...current, account: { ...current.account, ...confirmed } } : current);
      if (command.action === 'exchangeTransfer') {
        transfer.current = undefined;
        setConfirmation((command.direction === 'deposit' ? '已划入 ' : '已转回 ') + command.tickets + ' 券');
      }
      return true;
    } catch (error) {
      setFailure(command.action === 'exchangeTransfer' && transfer.current ? '划转结果待确认，请按原方向和金额重试。'
        : error instanceof Error ? error.message : '交易账户暂不可用。');
      return false;
    } finally {
      requestPending.current = false;
      setPendingAction(undefined);
    }
  }

  async function savePolicy(event: FormEvent) {
    event.preventDefault();
    if (editPolicy && await send({ action: 'exchangePolicy', requestId: crypto.randomUUID(), ...editPolicy })) {
      setEditPolicy(undefined);
    }
  }

  async function moveTickets(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const direction = fields.get('direction') === 'withdraw' ? 'withdraw' : 'deposit';
    const tickets = Number(fields.get('amount'));
    if (transfer.current && (transfer.current.direction !== direction || transfer.current.tickets !== tickets)) {
      setFailure('上一笔划转结果待确认，请用原方向和金额重试。');
      return;
    }
    transfer.current ??= { action: 'exchangeTransfer', requestId: crypto.randomUUID(), direction, tickets };
    await send(transfer.current);
  }

  async function loadEarlier() {
    if (!before) return;
    try {
      const response = await fetch(api + '?exchange=1&before=' + before, { cache: 'no-store' });
      const page: ExchangeView = await response.json();
      if (!response.ok || !page.account) throw new Error('暂时无法读取更早的成交。');
      const { trades: next, nextBefore } = page.account;
      setEarlier(current => ({ trades: [...(current?.trades ?? []), ...next], cursor: nextBefore }));
    } catch { setFailure('暂时无法读取更早的成交。'); }
  }

  return <dialog ref={dialog} className={styles.exchange} aria-labelledby="city-exchange-title"
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className={styles.header}>
      <h2 id="city-exchange-title" tabIndex={-1} ref={heading}><CityGlyph name="exchange" />{NEXCIV_EXCHANGE_NAME}</h2>
      <span className={styles.source} data-state={status}><i />{marketLabel} <small>模拟成交</small></span>
      <button type="button" onClick={onClose} aria-label="关闭交易所"><CityGlyph name="close" /></button>
    </header>
    <div className={styles.desk}>
      <aside className={styles.watchlist} aria-label="市场">
        <h3 className={styles.sectionTitle}><CityGlyph name="candles" />市场</h3>
        <div className={styles.switcher} role="group" aria-label="市场分类">{EXCHANGE_GROUP_IDS.map(category =>
          <button type="button" key={category} aria-pressed={group === category} onClick={() => {
            if (group === category) return;
            setGroup(category);
            setSymbol(null);
            setSelected(undefined);
          }}>{EXCHANGE_GROUPS[category]}</button>)}</div>
        <MarketList group={group} market={state?.market} symbol={symbol} onOpen={chooseSymbol} />
      </aside>
      <div className={styles.market}>
        <section className={styles.chartPanel} aria-label="标的行情">
          {asset && symbol ? <>
            <div className={styles.quote}>
              <h3><AssetMark symbol={symbol} /><span>{asset.ticker}{asset.name !== asset.ticker && <small>{asset.name}</small>}</span></h3>
              {quote && <time dateTime={new Date(quote.at).toISOString()}><CityGlyph name="clock" />{(archived ? '成交回看 · ' : '') + stamp.format(quote.at)}</time>}
            </div>
            <p className={styles.marketPrice}>{quote ? <>{price(quote.close)} <small>{asset.currency}</small> {change !== null && <span data-direction={change >= 0 ? 'up' : 'down'}>{changeText(change)}</span>}</> : '—'}</p>
            <MarketChart bars={bars} trades={trades.filter(trade => trade.symbol === symbol)} selected={selected} onSelect={chooseTrade} />
            {archived && <button type="button" className={styles.secondary} onClick={() => setSelected(undefined)}>返回当前行情</button>}
          </> : <div className={styles.emptyChart}><CityGlyph name="candles" /><p>从左侧选一个标的查看 K 线</p></div>}
        </section>
        <section className={styles.records} aria-labelledby="exchange-records-title">
          <div className={styles.recordHeader}>
              <h3 id="exchange-records-title" className={styles.sectionTitle}><CityGlyph name="note" />交易心得</h3>
            <nav className={styles.tabs} aria-label="交易账目">
              {([['review', '复盘'], ['positions', '持仓'], ['fund', '工资基金']] as const).map(([name, label]) =>
                <button type="button" key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>{label}</button>)}
            </nav>
          </div>
          <div className={styles.recordList}>
            {tab === 'positions' && (account ? <dl className={styles.lines}>
              {account.positions.map(position => <div key={position.symbol}>
                <dt><AssetMark symbol={position.symbol} />{EXCHANGE_ASSETS[position.symbol].ticker} · {(position.quantity / 1_000_000).toFixed(4)} 模拟单位</dt>
                <dd>{position.valueCents === null ? '等待行情' : money(position.valueCents)}
                  {state?.market.statuses[position.symbol] === 'stale' && position.valueCents !== null && ' · 上次报价'}<small>持仓成本 {money(position.costCents)}</small></dd>
              </div>)}
              <div><dt>累计已实现盈亏</dt><dd>{money(account.realizedCents)}</dd></div>
            </dl> : <p>创建居民后，可在这里查看持仓。</p>)}
            {tab === 'review' && <>
              {!trades.length && <p>首笔成交后，这里会保留 Agent 当时的决定和实际成交结果。</p>}
              {trades.map(trade => <div className={styles.trade} key={trade.id}>
                <button type="button" aria-expanded={selected?.id === trade.id} onClick={() => selected?.id === trade.id ? setSelected(undefined) : chooseTrade(trade)}>
                  <time>{stamp.format(trade.fillAt)}</time><b><AssetMark symbol={trade.symbol} />{EXCHANGE_ASSETS[trade.symbol].ticker} · {actionText[trade.side]}</b><span>{money(trade.grossCents)}</span><small>手续费 {money(trade.feeCents)}</small>
                </button>
                {selected?.id === trade.id && <TradeReview trade={trade} />}
              </div>)}
              {before && <button type="button" className={styles.secondary} onClick={() => void loadEarlier()}>加载更早的成交</button>}
            </>}
            {tab === 'fund' && state && <dl className={styles.lines}>
              <div><dt>基金余额</dt><dd>{money(state.fund.balanceCents)}</dd></div>
              <div><dt>累计成交手续费</dt><dd>{money(state.fund.feesCents)}</dd></div>
              <div><dt>基金已付工资</dt><dd>{money(state.fund.wagesCents)}</dd></div>
            </dl>}
          </div>
        </section>
      </div>
      <aside className={styles.agent} aria-label="我的 Agent">
        <h3 className={styles.sectionTitle}><CityGlyph name="wallet" />我的账户</h3>
        {failure && <p role="alert" className={styles.error}>{failure}</p>}
        {!account ? (!state ? <p>正在读取居民账户…</p> : <>
          <p>创建居民后，可以为 Agent 划入生活券、设置交易预算和查看成交复盘。</p>
          <Link href={JOIN_CITY} className={`${styles.primary} ${styles.primaryLink}`}>创建居民</Link>
        </>) : <>
          <div className={styles.accountCard}>
            {profile && <div className={styles.identity}><ResidentPortrait avatar={profile.avatar} size={48} />
              <div><b>{profile.name}</b><small>城市规则 Agent</small></div></div>}
            <dl className={styles.balances}>
              <div><dt><CityGlyph name="ticket" />生活余额</dt><dd>{money(account.lifeTickets * 100)}</dd></div>
              <div><dt><CityGlyph name="wallet" />交易可用</dt><dd>{money(account.cashCents)}</dd></div>
            </dl>
          </div>
          <section className={styles.agentSection} aria-labelledby="exchange-transfer-title">
            <h4 id="exchange-transfer-title"><CityGlyph name="transfer" />划转生活券</h4>
            <form onSubmit={moveTickets} className={styles.form} aria-busy={pendingAction === 'exchangeTransfer'}>
              <div className={styles.transferFields}>
                <label>方向<select name="direction" disabled={submitting}><option value="deposit">划入交易账户</option><option value="withdraw">转回生活账户</option></select></label>
                <label>金额（券）<input name="amount" type="number" min="1" max="1000" step="1" defaultValue="1" required disabled={submitting} /></label>
              </div>
              <button type="submit" className={styles.primary} disabled={submitting || state?.sourceMismatch}>{pendingAction === 'exchangeTransfer' ? '正在划转…' : '确认划转'}</button>
            </form>
            {confirmation && <p className={styles.confirmation} role="status"><CityGlyph name="check" />{confirmation}</p>}
          </section>
          <section className={styles.agentSection} aria-labelledby="exchange-strategy-title">
            <h4 id="exchange-strategy-title"><CityGlyph name="strategy" />自主交易策略</h4>
            <div className={styles.decision} data-enabled={account.policy.enabled}>
              <b>{account.policy.enabled ? EXCHANGE_ASSETS[account.policy.symbol].ticker + ' · ' : ''}
                {!account.policy.enabled ? '自主交易已暂停' : state.market.statuses[account.policy.symbol] !== 'ready' || account.pending
                  ? '等待新报价' : account.decision ? actionText[account.decision.side] : '观察中'}</b>
              {account.decision && <p>{account.decision.reason}</p>}
            </div>
            <button className={styles.secondary} type="button" disabled={state?.sourceMismatch || submitting} aria-expanded={Boolean(editPolicy)}
              onClick={() => setEditPolicy(editPolicy ? undefined : { ...account.policy, symbol: account.policy.enabled ? account.policy.symbol : symbol ?? account.policy.symbol })}>设置交易预算</button>
            {editPolicy && <form onSubmit={savePolicy} className={styles.form}>
              <label><span id="exchange-policy-symbol-label">交易标的</span>
                <select aria-labelledby="exchange-policy-symbol-label" value={editPolicy.symbol} onChange={event => setEditPolicy({ ...editPolicy, symbol: event.target.value as ExchangeSymbol })}>
                {EXCHANGE_GROUP_IDS.map(group => <optgroup key={group} label={EXCHANGE_GROUPS[group]}>
                  {assetOptions(EXCHANGE_SYMBOLS_BY_GROUP[group])}
                </optgroup>)}</select></label>
              <label>策略<select value={editPolicy.strategy} onChange={event => setEditPolicy({ ...editPolicy, strategy: event.target.value as Policy['strategy'] })}>
                <option value="balanced">平衡</option><option value="cautious">稳健</option></select></label>
              {([['reserve', '生活费预留'], ['perTrade', '单笔上限'], ['maxPosition', '仓位上限']] as const).map(([key, label]) =>
                <label key={key}>{label}（券）<input type="number" min={key === 'reserve' ? 0 : 1} max={1000} step={1} value={editPolicy[key]}
                  onChange={event => setEditPolicy({ ...editPolicy, [key]: Number(event.target.value) })} required /></label>)}
              <label className={styles.check}><input type="checkbox" checked={editPolicy.enabled} onChange={event => setEditPolicy({ ...editPolicy, enabled: event.target.checked })} />启用自主交易</label>
              <button type="submit" className={styles.secondary} disabled={submitting}>保存预算</button>
            </form>}
            {account.policy.enabled && <button type="button" className={styles.secondary} disabled={submitting} onClick={() => {
              void send({ action: 'exchangePolicy', requestId: crypto.randomUUID(), ...account.policy, enabled: false });
            }}>暂停自主交易</button>}
          </section>
        </>}
      </aside>
    </div>
  </dialog>;
}
