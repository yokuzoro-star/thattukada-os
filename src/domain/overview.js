// Main Dashboard: the three businesses side by side, for reporting only.
// Each business is computed by its own module; nothing here writes or mixes records.
// Combined result = Thattukada operating profit + Lottery net earnings + Other Sales net.
// Lottery gross ticket sales are reported but are never part of the result.

import { profitAndLoss } from './reports.js';
import { lotterySummary } from './lottery.js';
import { otherSummary } from './other-sales.js';

export async function overview(repo, range) {
  const [pnl, lot, oth] = await Promise.all([profitAndLoss(repo, range), lotterySummary(repo, range), otherSummary(repo, range)]);
  const s = pnl.sales;
  const collected = (m) => s.by_method[m] - s.refunds_by_method[m] + (s.repayments[m] || 0);
  const thattukada = {
    net_sales: s.net, operating_profit: pnl.operating_profit, expenses: pnl.expenses.total,
    cash: collected('cash'), upi: collected('upi'), credit_sales: s.by_method.credit, is_estimate: pnl.is_estimate, warnings: pnl.warnings,
  };
  const lottery = {
    gross_sales: lot.gross_sales, ticket_margin: lot.ticket_margin, commission_received: lot.commission_received,
    commission_outstanding: lot.commission_outstanding, net_earnings: lot.net_earnings, expenses: lot.expenses,
    cash: lot.by_method.cash + lot.commission_by_method.cash, upi: lot.by_method.upi + lot.commission_by_method.upi,
    tickets_sold: lot.tickets.sold, prizes_pending: lot.prizes.pending_amount,
  };
  const other = {
    revenue: oth.revenue, gross_profit: oth.gross_profit, net: oth.net, expenses: oth.expenses,
    cash: oth.by_method.cash, upi: oth.by_method.upi, cost_missing_lines: oth.cost_missing_lines, sale_count: oth.sale_count,
  };
  return {
    range, thattukada, lottery, other,
    combined: {
      result: thattukada.operating_profit + lottery.net_earnings + other.net,
      cash: thattukada.cash + lottery.cash + other.cash,
      upi: thattukada.upi + lottery.upi + other.upi,
      expenses: { thattukada: thattukada.expenses, lottery: lottery.expenses, other: other.expenses, total: thattukada.expenses + lottery.expenses + other.expenses },
    },
  };
}
