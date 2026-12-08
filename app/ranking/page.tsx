"use client";

import { useEffect, useMemo, useState } from "react";
import initialData from "@/src/data/data.json";
import { CLASS_ORDER } from "@/lib/ships";
import { calcTotalsByClass } from "@/lib/ranking";
import Link from "next/link";
import TopSwitch from "../TopSwitch";
import styles from "./ranking.module.css";

type OwnedItem = { name: string; type: string };
type UsersMap = Record<string, OwnedItem[]>;
type SeriesPointsMap = Partial<Record<string, number>>;
type SeriesPointsByUserMap = Record<string, SeriesPointsMap>;

const UNUSED_CLASSES = [
  "フリゲート",
  "駆逐艦",
  "巡洋艦",
  "戦闘機",
  "護送艦",
  "巡洋戦艦",
  "航空母艦",
  "支援艦",
  "戦艦",
] as const;

type UnusedClass = (typeof UNUSED_CLASSES)[number];
type UnusedPointsMap = Partial<Record<UnusedClass, number>>;
type UnusedPointsByUserMap = Record<string, UnusedPointsMap>;

const STORAGE_KEY_USERS = "senryoku_users_local_v1";
const STORAGE_KEY_SERIES_POINTS_BY_USER = "senryoku_series_points_by_user_local_v1";
const STORAGE_KEY_UNUSED_POINTS_BY_USER = "senryoku_unused_points_by_user_local_v1";

const CLASS_COLOR: Record<string, string> = {
  フリゲート: "#9fc5e8",
  駆逐艦: "#ffe599",
  巡洋艦: "#93c47d",
  護送艦: "#f9cb9c",
  戦闘機: "#c27ba0",
  巡洋戦艦: "#3c78d8",
  航空母艦: "#f1c232",
  支援艦: "#cc4125",
  戦艦: "#674ea7",
  総合Pt: "#ff0000",
};

export default function RankingPage() {
  const [includeTop, setIncludeTop] = useState(false);
  const [tops, setTops] = useState<SeriesPointsByUserMap>({});
  const [users, setUsers] = useState<UsersMap>({});
  const [seriesPointsByUser, setSeriesPointsByUser] = useState<SeriesPointsByUserMap>({});
  const [unusedPointsByUser, setUnusedPointsByUser] = useState<UnusedPointsByUserMap>({});

  useEffect(() => {
    try {
      const savedUsers = localStorage.getItem(STORAGE_KEY_USERS);
      const savedPts = localStorage.getItem(STORAGE_KEY_SERIES_POINTS_BY_USER);
      const savedUnused = localStorage.getItem(STORAGE_KEY_UNUSED_POINTS_BY_USER);

      setUsers(savedUsers ? JSON.parse(savedUsers) : ((initialData as any).users || {}));
      setSeriesPointsByUser(savedPts ? JSON.parse(savedPts) : {});
      setUnusedPointsByUser(savedUnused ? JSON.parse(savedUnused) : {});
      setTops(JSON.parse(localStorage.getItem("senryoku_top_auth_by_user_local_v1") || "{}") ?? {});
    } catch {
      setUsers(((initialData as any).users || {}) as UsersMap);
      setSeriesPointsByUser({});
      setUnusedPointsByUser({});
    }
  }, []);

  const rankingByClass = useMemo(() => {
    const result: Record<string, { user: string; pt: number }[]> = {};

    for (const cls of CLASS_ORDER) {
      const rows = Object.keys(users).map((user) => {
        const ownedList = users[user] || [];
        const seriesPoints = seriesPointsByUser[user] || {};
        const unusedPoints = unusedPointsByUser[user] || {};
        const totals = calcTotalsByClass(ownedList, seriesPoints, unusedPoints, includeTop ? tops[user] : undefined);

        return {
          user,
          pt: totals[cls] ?? 0,
        };
      });

      rows.sort((a, b) => b.pt - a.pt || a.user.localeCompare(b.user, "ja"));
      result[cls] = rows;
    }

    return result;
  }, [users, seriesPointsByUser, unusedPointsByUser, tops, includeTop]);

  const [category,setCategory] = useState("すべて");
  const classes = ["総合Pt", ...CLASS_ORDER.filter(c => c !== "総合Pt")];
  return <main className={styles.page}>
    <header className={styles.hero}>
      <Link href="/">← メイン画面</Link>
      <h1>ポイントランキング</h1>
      <span>登録 {Object.keys(users).length} 人　／　各分類 上位20人</span>
    </header>
    <TopSwitch value={includeTop} change={setIncludeTop}/>
    <nav className={styles.filters} aria-label="表示する分類">
      {["すべて",...classes].map(c=><button type="button" key={c} aria-pressed={category===c} onClick={()=>setCategory(c)}>{c}</button>)}
    </nav>
    <div className={styles.grid}>
      {classes.filter(c=>category==="すべて"||category===c).map(c=><section key={c} className={styles.card}>
        <h2 style={{borderLeftColor:CLASS_COLOR[c]}}>{c}<small>{includeTop?"TOP認証込み":"通常"}</small></h2>
        {!rankingByClass[c]?.length && <p>表示できるデータがありません。</p>}
        {rankingByClass[c]?.slice(0,20).map(({user,pt},i)=>
          <Link className={styles.row} key={user} href={`/user/${encodeURIComponent(user)}`}>
            <b>{i+1}</b><span>{user}</span><strong>{pt.toLocaleString("ja-JP")} <small>Pt</small></strong>
            <i aria-hidden="true"><em style={{background:CLASS_COLOR[c],width:Math.max(0,100*pt/Math.max(1,rankingByClass[c][0].pt))+"%"}}/></i>
          </Link>)}
      </section>)}
    </div>
  </main>;
}
