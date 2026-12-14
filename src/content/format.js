// Formatting helpers for the card (exposed as self.MSFormat).
(() => {
  const SUB = "₀₁₂₃₄₅₆₇₈₉";

  const usd = (n) => {
    if (n == null || !isFinite(n)) return "—";
    const a = Math.abs(n);
    if (a >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
    if (a >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
    if (a >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
    return `$${n.toFixed(0)}`;
  };

  // $0.000003631 -> $0.0₅3631, the zero-count style DEX traders read.
  const price = (n) => {
    if (n == null || !isFinite(n) || n <= 0) return "—";
    if (n >= 1) return `$${n.toLocaleString("en-US", { maximumFractionDigits: n >= 1000 ? 0 : 4 })}`;
    if (n >= 0.0001) return `$${Number(n.toPrecision(4))}`;
    const frac = n.toFixed(20).split(".")[1];
    const zeros = frac.match(/^0*/)[0].length;
    return `$0.0${String(zeros).split("").map((d) => SUB[d]).join("")}${frac.slice(zeros, zeros + 4).replace(/0+$/, "")}`;
  };

  const pct = (n, digits = 1) => (n == null || !isFinite(n) ? "—" : `${n > 0 ? "+" : ""}${Number(n).toFixed(digits)}%`);

  const count = (n) => (n == null ? "—" : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}K` : n.toLocaleString("en-US"));

  // 3d, 5h, 2mo, 1y 4mo
  const age = (ts) => (ts ? duration(Date.now() - ts) : "—");

  const duration = (ms) => {
    if (ms == null) return "—";
    const s = ms / 1000;
    if (s < 60) return `${Math.max(1, Math.round(s))}s`;
    const m = s / 60;
    if (m < 60) return `${Math.floor(m)}m${s % 60 >= 1 && m < 10 ? ` ${Math.floor(s % 60)}s` : ""}`;
    const h = m / 60;
    if (h < 48) return `${Math.floor(h)}h`;
    const d = h / 24;
    if (d < 60) return `${Math.floor(d)}d`;
    const mo = d / 30.44;
    if (mo < 24) return `${Math.floor(mo)}mo`;
    return Math.floor(mo % 12) ? `${Math.floor(mo / 12)}y ${Math.floor(mo % 12)}mo` : `${Math.floor(mo / 12)}y`;
  };

  const date = (ts) => (ts ? new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—");

  const short = (a) => (a && a.length > 10 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a || "");

  self.MSFormat = { usd, price, pct, count, age, duration, date, short };
})();
