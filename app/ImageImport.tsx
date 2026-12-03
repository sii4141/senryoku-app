"use client";
import { useState } from "react";

type Entry = { series: string; top: number; pt: number };
type Row = { file: string; name: string; series: string; top: string; pt: string; checked: boolean };
const normalize = (s: string) => s.normalize("NFKC").replace(/[\s・-]/g, "");

export default function ImageImport({ user, names, apply }: { user: string; names: string[]; apply: (rows: Entry[]) => void }) {
  const [files, setFiles] = useState<File[]>([]);

  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  async function read() {
    if (busy || !files.length || files.length > 10) return;
    if (!confirm(`${files.length}枚をGoogleへ送信して読み取ります。`)) return;
    setBusy(true);
    setRows([]);
    const errors: string[] = [];
    try {
      for (const [i, file] of files.entries()) {
        setNotice(`読み取り中：${i + 1}/${files.length}`);
        try {
          if (file.size > 4 * 1024 * 1024) throw new Error("4MBを超えています");
          const res = await fetch("/api/image-import", { method: "POST", headers: {
            "Content-Type": file.type,
          }, body: file });
          const data = await res.json();
          if (!res.ok) {
            if (res.status === 429 || res.status === 503) {
              errors.push(data.error);
              break;
            }
            throw new Error(data.error);
          }
          if (!data.rows.length) throw new Error("設計図を検出できませんでした");
          const found: Row[] = data.rows.map((row: { name: string; top: number | null; pt: number | null }) => {
            const prefix = normalize(row.name).replace(/[.‥…]+$/u, "");
            const exact = names.filter((name) => normalize(name) === prefix);
            const matches = !prefix ? [] : exact.length ? exact :
              names.filter((name) => normalize(name).startsWith(prefix));
            return { file: file.name, name: row.name, series: matches.length === 1 ? matches[0] : "",
              top: row.top === null ? "" : String(row.top), pt: row.pt === null ? "" : String(row.pt),
              checked: matches.length === 1 && row.top != null && row.pt != null };
          });
          setRows((previous) => [...previous, ...found]);
        } catch (error) {
          errors.push(`${file.name}: ${error instanceof Error ? error.message : "読み取り失敗"}`);
        }
      }
      setNotice(errors.length ? errors.join(" / ") : "読み取り完了。設計図・TOP・技術Ptが揃った行は選択済みです。反映前に元画像と照合してください。");
    } finally { setBusy(false); }
  }
  function save() {
    const selected = rows.filter((row) => row.checked);
    if (!selected.length) return;
    if (selected.some((row) => !names.includes(row.series) || !/^\d+$/.test(row.top) || Number(row.top) > 20 || !/^\d+$/.test(row.pt) || !Number.isSafeInteger(Number(row.pt)))) {
      setNotice("選んだ行の設計図名・TOP（0〜20）・技術Ptを確認してください。"); return;
    }
    if (new Set(selected.map((row) => row.series)).size !== selected.length) {
      setNotice("同じ設計図は1行だけ選択してください。"); return;
    }
    if (!confirm(`${user}のTOP・技術Ptを${selected.length}件上書きしますか？`)) return;
    apply(selected.map((row) => ({ series: row.series, top: Number(row.top), pt: Number(row.pt) })));
    setRows((previous) => previous.filter((row) => !row.checked));
    setNotice("保存待ちに追加しました。画面上部の保存状態を確認してください。");
  }
  function update(index: number, patch: Partial<Row>) {
    setRows((previous) => previous.map((row, i) => i === index ? { ...row, ...patch } : row));
  }
  return <section className="section-card" style={{ marginBottom: 12 }}>
    <details>
      <summary>画像からTOP・技術Ptを一括入力</summary>
      <p style={{ color: "#c62828", fontWeight: 700 }}>
        注意：「詳細モード」をOFFにした状態で写真を撮ってください。詳細モードは、設計図画面の右下で変更できます。
      </p>
      <figure style={{ margin: "12px 0" }}>
        <figcaption>入力用の参考画像（タップで拡大）</figcaption>
        <a href="/blueprint-example.png" target="_blank" rel="noopener noreferrer">
          <img src="/blueprint-example.png" alt="詳細モードをOFFにした艦船設計図の一覧。艦名とその下の数字が見えるように撮影してください。" loading="lazy"
            style={{ display: "block", width: "100%", maxWidth: 480, height: "auto", borderRadius: 8, marginTop: 6 }} />
        </a>
      </figure>
      <p>対象：{user}。画像はGoogle Geminiへ送信されます。所有状態は変更しません。</p>
      <p>全員合計で1日1,000枚まで（日本時間0時リセット）。1回10枚まで。読み取り失敗も送信枚数に含みます。</p>
      <div><input aria-label="画像を選択" type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={busy} onChange={(e) => {
        const next = Array.from(e.target.files || []);
        setFiles(next); setRows([]); setNotice(next.length > 10 ? "一度に選べる画像は10枚までです。" : "");
      }} /></div>
      <button type="button" disabled={busy || !files.length || files.length > 10} onClick={() => void read()}>{files.length}枚を読み取る</button>
      <p role="status">{notice}</p>
      {rows.map((row, i) => <fieldset key={i} style={{ minWidth: 0, marginBottom: 8 }} disabled={busy}>
        <legend style={{ overflowWrap: "anywhere" }}>{row.file}：{row.name || "艦名不明"}</legend>
        <label><input type="checkbox" checked={row.checked} onChange={(e) => update(i, { checked: e.target.checked })} /> 確認済み</label>
        <select aria-label="設計図名" style={{ width: "100%" }} value={row.series} onChange={(e) => update(i, { series: e.target.value })}>
          <option value="">設計図を選択</option>{names.map((name) => <option key={name}>{name}</option>)}
        </select>
        <label>TOP <input type="number" style={{ width: 64 }} min={0} max={20} value={row.top} onChange={(e) => update(i, { top: e.target.value })} /></label>{" "}
        <label>技術Pt <input type="number" style={{ width: 90 }} min={0} value={row.pt} onChange={(e) => update(i, { pt: e.target.value })} /></label>
      </fieldset>)}
      <button type="button" disabled={busy || !rows.some((row) => row.checked)} onClick={save}>確認済みの行を一括反映</button>
    </details>
  </section>;
}
