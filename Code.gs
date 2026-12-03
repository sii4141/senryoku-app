const SHEET_OWNED = "所持設計図";
const SHEET_MASTER = "データ(変更禁止)";
const SHEET_TOP_AUTH = "トップ認証";
const SHEET_ACCOUNT_INFO = "アカウント情報";
const TOP_AUTH_USER_COL = 2; // B

const USER_COL = 2;
const USER_ROW_START = 3;
const USER_ROW_END = 149;

const MASTER_NAME_COL = 19; // S
const MASTER_KEY_COL = 20;  // T

// 未使用Pt列は列記号ではなく、所持設計図シート2行目の見出しとの完全一致で検索する。
const UNUSED_CLASS_HEADER = {
  "フリゲート": "フリゲ",
  "駆逐艦": "駆逐艦",
  "巡洋艦": "巡洋艦",
  "戦闘機": "戦闘機",
  "護送艦": "護送艦",
  "巡洋戦艦": "巡戦",
  "航空母艦": "空母",
  "支援艦": "支援艦",
  "戦艦": "戦艦",
};

const UNUSED_CLASSES = Object.keys(UNUSED_CLASS_HEADER);
const LOG_SPREADSHEET_ID = "14eiFaTJHMedvz0N08Nz00n4-k30iPoiWIgkNZyXb7IY";
const LOG_SHEET_NAME = "操作ログ";

function doGet() {
  return jsonOut_({ ok: true, msg: "ok" });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  let deletionId = "";

  try {
    const body = JSON.parse((e.postData && e.postData.contents) || "{}");
    const action = String(body.action || "").trim();
    if (action === "deleteUser") {
      deletionId = Utilities.getUuid();
      console.info("deleteUser " + deletionId + " ロック取得待ち");
    }
    lock.waitLock(30000);
    if (deletionId) console.info("deleteUser " + deletionId + " ロック取得済み");

    if (action === "logAction") {
      return jsonOut_(logAction_(body));
    }

    if (action === "getUserHistory") {
      return jsonOut_(getUserHistory_(
        String(body.userName || "").trim(),
        body.limit
      ));
    }

    if (action === "createUser") {
      return jsonOut_(createUser_(String(body.userName || "").trim()));
    }

    if (action === "deleteUser") {
      return jsonOut_(deleteUserWithLog_(body, deletionId));
    }

    if (action === "upsertAccountInfo") {
      return jsonOut_(upsertAccountInfo_(
        String(body.userName || "").trim(),
        String(body.accountType || "").trim(),
        String(body.mainUserName || "").trim()
      ));
    }

    if (action === "upsertOwn") {
      return jsonOut_(upsertOwn_(
        String(body.userName || "").trim(),
        String(body.shipName || "").trim(),
        String(body.series || "").trim(),
        body.own
      ));
    }

    if (action === "batchUpsertOwn") {
      return jsonOut_(batchUpsertOwn_(body.changes));
    }

    if (action === "upsertPt") {
      return jsonOut_(upsertPt_(
        String(body.userName || "").trim(),
        String(body.series || "").trim(),
        body.pt
      ));
    }

    if (action === "upsertUnusedPt") {
      return jsonOut_(upsertUnusedPt_(
        String(body.userName || "").trim(),
        String(body.cls || "").trim(),
        body.pt
      ));
    }

    if (action === "batchUpsertPoints") {
      return jsonOut_(batchUpsertPoints_(body.changes));
    }

    if (action === "batchUpsertTopAuth") {
      return jsonOut_(batchUpsertTopAuth_(body.changes));
    }

    if (action === "export") {
      return jsonOut_(Object.assign({ ok: true }, export_()));
    }

    return jsonOut_({ ok: false, error: "unknown action", action: action });
  } catch (err) {
    if (deletionId) console.error("deleteUser " + deletionId + " " + String(err));
    return jsonOut_({
      ok: false,
      error: err && err.stack ? err.stack : String(err),
    });
  } finally {
    try {
      lock.releaseLock();
    } catch (_) {}
  }
}

function createUser_(userName) {
  if (!userName) return { ok: false, error: "empty userName" };

  const existingRow = findUserRow_(userName);
  if (existingRow > 0) {
    return { ok: true, status: "exists", row: existingRow };
  }

  const sh = getOwnedSheet_();
  const numRows = USER_ROW_END - USER_ROW_START + 1;
  const values = sh.getRange(USER_ROW_START, USER_COL, numRows, 1).getValues();

  for (let i = 0; i < values.length; i++) {
    if (!String(values[i][0] || "").trim()) {
      const row = USER_ROW_START + i;
      sh.getRange(row, USER_COL).setValue(userName);
      return { ok: true, status: "created", row: row };
    }
  }

  return { ok: false, error: "no empty row" };
}

function upsertOwn_(userName, shipName, series, own) {
  if (!userName || !shipName) {
    return { ok: false, error: "missing userName or shipName" };
  }

  const row = ensureUserRow_(userName);
  const shipColLetter = findColLetterByName_(shipName);

  if (!shipColLetter) {
    return { ok: false, error: "ship not found in master", shipName: shipName };
  }

  const sh = getOwnedSheet_();
  const shipCol = letterToColumn_(shipColLetter);
  const isOwned = !(
    own === false || own === "false" || own === 0 || own === "0" ||
    own === null || typeof own === "undefined"
  );

  let initializedSeriesPt = false;
  let seriesColLetter = "";

  // 所有に変える前に同シリーズのモデルが1つもなく、Ptセルも空欄なら0にする。
  // すでに0を含む数値が入力されている場合は、その値を維持する。
  // 所有更新とPt初期化を同じロック内で行うため、同時操作でも判定がずれない。
  if (isOwned && series) {
    seriesColLetter = findColLetterByName_(series);

    if (seriesColLetter) {
      const seriesCol = letterToColumn_(seriesColLetter);
      const memberRange = findSeriesMemberRange_(sh, seriesCol);

      if (memberRange && memberRange.startCol <= memberRange.endCol) {
        const memberValues = sh
          .getRange(row, memberRange.startCol, 1, memberRange.endCol - memberRange.startCol + 1)
          .getDisplayValues()[0];

        const alreadyOwnsSeries = memberValues.some(function (value) {
          return String(value || "").trim() === "◯";
        });

        const seriesPtCell = sh.getRange(row, seriesCol);
        const seriesPtIsBlank = String(seriesPtCell.getDisplayValue() || "").trim() === "";

        if (!alreadyOwnsSeries && seriesPtIsBlank) {
          seriesPtCell.setValue(0);
          initializedSeriesPt = true;
        }
      }
    }
  }

  sh.getRange(row, shipCol).setValue(isOwned ? "◯" : "-");

  return {
    ok: true,
    row: row,
    colLetter: shipColLetter,
    own: isOwned,
    series: series,
    seriesColLetter: seriesColLetter,
    initializedSeriesPt: initializedSeriesPt,
  };
}

function batchUpsertOwn_(changes) {
  if (!Array.isArray(changes) || changes.length === 0) {
    return { ok: false, error: "empty ownership changes" };
  }

  if (changes.length > 500) {
    return { ok: false, error: "too many ownership changes" };
  }

  const sheet = getOwnedSheet_();
  const lastCol = sheet.getLastColumn();
  const headers = sheet.getRange(2, 1, 1, lastCol).getDisplayValues()[0];
  const masterEntries = getMasterEntries_();
  const masterByName = {};

  masterEntries.forEach(function (entry) {
    masterByName[normalize_(entry.name)] = entry.colLetter;
  });

  // ユーザー行は一括で1回だけ読み込む。
  const userValues = sheet
    .getRange(USER_ROW_START, USER_COL, USER_ROW_END - USER_ROW_START + 1, 1)
    .getDisplayValues();
  const userRows = {};
  userValues.forEach(function (row, index) {
    const userName = String(row[0] || "").trim();
    if (userName) userRows[userName] = USER_ROW_START + index;
  });

  const prepared = [];
  const errors = [];
  const affectedRows = {};

  changes.forEach(function (change) {
    const userName = String(change.userName || "").trim();
    const shipName = String(change.shipName || "").trim();
    const series = String(change.series || "").trim();

    if (!userName || !shipName) {
      errors.push({ ok: false, error: "missing userName or shipName", userName: userName, shipName: shipName });
      return;
    }

    let row = userRows[userName];
    if (!row) {
      row = ensureUserRow_(userName);
      userRows[userName] = row;
    }

    const shipColLetter = masterByName[normalize_(shipName)] || "";
    if (!shipColLetter) {
      errors.push({ ok: false, error: "ship not found in master", shipName: shipName });
      return;
    }

    const isOwned = !(
      change.own === false || change.own === "false" ||
      change.own === 0 || change.own === "0" ||
      change.own === null || typeof change.own === "undefined"
    );
    const seriesColLetter = series ? (masterByName[normalize_(series)] || "") : "";

    prepared.push({
      userName: userName,
      shipName: shipName,
      series: series,
      row: row,
      shipColLetter: shipColLetter,
      shipCol: letterToColumn_(shipColLetter),
      seriesColLetter: seriesColLetter,
      seriesCol: seriesColLetter ? letterToColumn_(seriesColLetter) : 0,
      own: isOwned,
    });
    affectedRows[row] = true;
  });

  // 不正な項目が1件でもあれば、部分反映せず全体を失敗させる。
  if (errors.length > 0) {
    return { ok: false, error: "invalid ownership changes", failed: errors };
  }

  // 影響する行だけを読み、変更前と変更後の状態をメモリ上で作る。
  const beforeRows = {};
  const afterRows = {};
  Object.keys(affectedRows).forEach(function (rowKey) {
    const row = Number(rowKey);
    const values = sheet.getRange(row, 1, 1, lastCol).getDisplayValues()[0];
    beforeRows[row] = values;
    afterRows[row] = values.slice();
  });

  prepared.forEach(function (change) {
    afterRows[change.row][change.shipCol - 1] = change.own ? "◯" : "-";
  });

  const ownedCells = new Set();
  const unownedCells = new Set();
  const initializePtCells = new Set();
  const initializedSeriesKeys = {};

  prepared.forEach(function (change) {
    const cellA1 = change.shipColLetter + change.row;
    if (change.own) ownedCells.add(cellA1);
    else unownedCells.add(cellA1);

    if (!change.own || !change.seriesCol) return;

    const seriesKey = change.row + "::" + change.seriesCol;
    if (Object.prototype.hasOwnProperty.call(initializedSeriesKeys, seriesKey)) return;
    initializedSeriesKeys[seriesKey] = false;

    let nextSeriesCol = lastCol + 1;
    for (let col = change.seriesCol + 1; col <= lastCol; col++) {
      if (String(headers[col - 1] || "").trim() === "Pt") {
        nextSeriesCol = col;
        break;
      }
    }

    const startCol = change.seriesCol + 1;
    const endCol = nextSeriesCol - 1;
    if (startCol > endCol) return;

    const before = beforeRows[change.row];
    const after = afterRows[change.row];
    const ownedBefore = before.slice(startCol - 1, endCol).some(function (value) {
      return String(value || "").trim() === "◯";
    });
    const ownedAfter = after.slice(startCol - 1, endCol).some(function (value) {
      return String(value || "").trim() === "◯";
    });
    const ptIsBlank = String(before[change.seriesCol - 1] || "").trim() === "";

    if (!ownedBefore && ownedAfter && ptIsBlank) {
      initializePtCells.add(change.seriesColLetter + change.row);
      initializedSeriesKeys[seriesKey] = true;
    }
  });

  // 値ごとにまとめ、スプレッドシートへの書き込み回数を最大3回にする。
  if (initializePtCells.size > 0) {
    sheet.getRangeList(Array.from(initializePtCells)).setValue(0);
  }
  if (ownedCells.size > 0) {
    sheet.getRangeList(Array.from(ownedCells)).setValue("◯");
  }
  if (unownedCells.size > 0) {
    sheet.getRangeList(Array.from(unownedCells)).setValue("-");
  }

  const results = prepared.map(function (change) {
    const seriesKey = change.row + "::" + change.seriesCol;
    return {
      ok: true,
      row: change.row,
      colLetter: change.shipColLetter,
      own: change.own,
      series: change.series,
      seriesColLetter: change.seriesColLetter,
      initializedSeriesPt: initializedSeriesKeys[seriesKey] === true,
    };
  });

  return {
    ok: true,
    processed: results.length,
    writeOperations:
      (initializePtCells.size > 0 ? 1 : 0) +
      (ownedCells.size > 0 ? 1 : 0) +
      (unownedCells.size > 0 ? 1 : 0),
    initializedSeriesPtCount: initializePtCells.size,
    results: results,
  };
}

function findSeriesMemberRange_(sheet, seriesCol) {
  const lastCol = sheet.getLastColumn();
  if (seriesCol < 1 || seriesCol >= lastCol) return null;

  const headers = sheet
    .getRange(2, seriesCol + 1, 1, lastCol - seriesCol)
    .getDisplayValues()[0];

  let nextSeriesCol = lastCol + 1;
  for (let i = 0; i < headers.length; i++) {
    if (String(headers[i] || "").trim() === "Pt") {
      nextSeriesCol = seriesCol + 1 + i;
      break;
    }
  }

  return {
    startCol: seriesCol + 1,
    endCol: nextSeriesCol - 1,
  };
}

function upsertPt_(userName, series, pt) {
  if (!userName || !series) {
    return { ok: false, error: "missing userName or series" };
  }

  const row = ensureUserRow_(userName);
  const colLetter = findColLetterByName_(series);
  if (!colLetter) {
    return { ok: false, error: "series not found in master", series: series };
  }

  const cell = getOwnedSheet_().getRange(row, letterToColumn_(colLetter));
  const parsed = parseNullablePoint_(pt);

  if (parsed === null) {
    cell.clearContent();
    return { ok: true, row: row, colLetter: colLetter, pt: null, cleared: true };
  }

  cell.setValue(parsed);
  return { ok: true, row: row, colLetter: colLetter, pt: parsed, cleared: false };
}

function findUnusedPtColumns_(sheet) {
  const lastCol = sheet.getLastColumn();
  if (lastCol < 1) return {};
  const headers = sheet.getRange(2, 1, 1, lastCol).getDisplayValues()[0];
  const columns = {};

  UNUSED_CLASSES.forEach(function (cls) {
    const expectedHeader = UNUSED_CLASS_HEADER[cls];
    for (let index = 0; index < headers.length; index++) {
      if (String(headers[index] || "") === expectedHeader) {
        columns[cls] = index + 1;
        break;
      }
    }
  });

  return columns;
}

function findUnusedPtColumn_(sheet, cls) {
  return findUnusedPtColumns_(sheet)[cls] || 0;
}

function upsertUnusedPt_(userName, cls, pt) {
  if (!userName || !cls) {
    return { ok: false, error: "missing userName or cls" };
  }

  if (!Object.prototype.hasOwnProperty.call(UNUSED_CLASS_HEADER, cls)) {
    return { ok: false, error: "unknown cls", cls: cls };
  }

  const sheet = getOwnedSheet_();
  const col = findUnusedPtColumn_(sheet, cls);
  if (!col) return { ok: false, error: "unused pt header not found in row 2", cls: cls };
  const colLetter = columnToLetter_(col);
  const row = ensureUserRow_(userName);
  const cell = sheet.getRange(row, col);
  const parsed = parseNullablePoint_(pt);

  if (parsed === null) {
    cell.clearContent();
    return { ok: true, row: row, colLetter: colLetter, pt: null, cleared: true };
  }

  cell.setValue(parsed);
  return { ok: true, row: row, colLetter: colLetter, pt: parsed, cleared: false };
}

function batchUpsertPoints_(changes) {
  if (!Array.isArray(changes) || changes.length === 0) {
    return { ok: false, error: "empty point changes" };
  }

  if (changes.length > 500) {
    return { ok: false, error: "too many point changes" };
  }

  const sheet = getOwnedSheet_();
  const unusedPtColumns = findUnusedPtColumns_(sheet);
  const masterEntries = getMasterEntries_();
  const masterByName = {};
  masterEntries.forEach(function (entry) {
    masterByName[normalize_(entry.name)] = entry.colLetter;
  });

  // ユーザー行を1回だけ読み込む。
  const userValues = sheet
    .getRange(USER_ROW_START, USER_COL, USER_ROW_END - USER_ROW_START + 1, 1)
    .getDisplayValues();
  const userRows = {};
  userValues.forEach(function (row, index) {
    const userName = String(row[0] || "").trim();
    if (userName) userRows[userName] = USER_ROW_START + index;
  });

  // 同じセルが複数回含まれている場合は最後の値を採用する。
  const changesByCell = {};
  const errors = [];

  changes.forEach(function (change) {
    const kind = String(change.kind || "").trim();
    const userName = String(change.userName || "").trim();
    if (!userName) {
      errors.push({ ok: false, error: "missing userName" });
      return;
    }

    let row = userRows[userName];
    if (!row) {
      row = ensureUserRow_(userName);
      userRows[userName] = row;
    }

    let colLetter = "";
    let targetName = "";

    if (kind === "series") {
      targetName = String(change.series || "").trim();
      colLetter = masterByName[normalize_(targetName)] || "";
      if (!targetName || !colLetter) {
        errors.push({ ok: false, error: "series not found in master", series: targetName });
        return;
      }
    } else if (kind === "unused") {
      targetName = String(change.cls || "").trim();
      colLetter = unusedPtColumns[targetName] ? columnToLetter_(unusedPtColumns[targetName]) : "";
      if (!targetName || !colLetter) {
        errors.push({ ok: false, error: "unused pt header not found in row 2", cls: targetName });
        return;
      }
    } else {
      errors.push({ ok: false, error: "unknown point kind", kind: kind });
      return;
    }

    const parsed = parseNullablePoint_(change.pt);
    const cellA1 = colLetter + row;
    changesByCell[cellA1] = {
      kind: kind,
      userName: userName,
      targetName: targetName,
      row: row,
      colLetter: colLetter,
      pt: parsed,
    };
  });

  // 不正な項目があれば、部分反映せず全体を失敗させる。
  if (errors.length > 0) {
    return { ok: false, error: "invalid point changes", failed: errors };
  }

  const clearCells = [];
  const cellsByValue = {};
  const prepared = Object.keys(changesByCell).map(function (cellA1) {
    const change = changesByCell[cellA1];
    if (change.pt === null) {
      clearCells.push(cellA1);
    } else {
      const valueKey = String(change.pt);
      if (!cellsByValue[valueKey]) cellsByValue[valueKey] = [];
      cellsByValue[valueKey].push(cellA1);
    }
    return change;
  });

  // 空欄化は1回、同じ数値は値ごとに1回のRangeListでまとめて反映する。
  if (clearCells.length > 0) {
    sheet.getRangeList(clearCells).clearContent();
  }
  Object.keys(cellsByValue).forEach(function (valueKey) {
    sheet.getRangeList(cellsByValue[valueKey]).setValue(Number(valueKey));
  });

  return {
    ok: true,
    processed: prepared.length,
    writeOperations: (clearCells.length > 0 ? 1 : 0) + Object.keys(cellsByValue).length,
    clearedCount: clearCells.length,
    results: prepared.map(function (change) {
      return {
        ok: true,
        kind: change.kind,
        userName: change.userName,
        targetName: change.targetName,
        row: change.row,
        colLetter: change.colLetter,
        pt: change.pt,
        cleared: change.pt === null,
      };
    }),
  };
}

function batchUpsertTopAuth_(changes) {
  if (!Array.isArray(changes) || changes.length === 0) {
    return { ok: false, error: "empty top auth changes" };
  }
  if (changes.length > 500) {
    return { ok: false, error: "too many top auth changes" };
  }

  const sheet = SpreadsheetApp.getActive().getSheetByName(SHEET_TOP_AUTH);
  if (!sheet) return { ok: false, error: "Sheet not found: " + SHEET_TOP_AUTH };

  const lastCol = Math.max(sheet.getLastColumn(), TOP_AUTH_USER_COL);
  const headers = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  const seriesCols = {};
  headers.forEach(function (value, index) {
    const name = normalize_(String(value || "").trim());
    if (name) seriesCols[name] = index + 1;
  });

  const lastRow = Math.max(sheet.getLastRow(), 1);
  const userRows = {};
  if (lastRow >= 2) {
    const userValues = sheet.getRange(2, TOP_AUTH_USER_COL, lastRow - 1, 1).getDisplayValues();
    userValues.forEach(function (row, index) {
      const userName = String(row[0] || "").trim();
      if (userName) userRows[userName] = index + 2;
    });
  }

  const preparedByCell = {};
  const errors = [];
  const newUserRows = {};
  let nextUserRow = Math.max(lastRow + 1, 2);

  changes.forEach(function (change) {
    const userName = String(change.userName || "").trim();
    const series = String(change.series || "").trim();
    const col = seriesCols[normalize_(series)] || 0;
    if (!userName || !series || !col) {
      errors.push({ ok: false, error: "missing user or series column", userName: userName, series: series });
      return;
    }

    let value = null;
    if (change.top !== null && change.top !== "" && change.top !== undefined) {
      value = Math.floor(Number(change.top));
      if (!Number.isFinite(value) || value < 0 || value > 20) {
        errors.push({ ok: false, error: "top auth must be 0-20", userName: userName, series: series });
        return;
      }
    }

    let row = userRows[userName];
    if (!row) {
      row = nextUserRow++;
      userRows[userName] = row;
      newUserRows[userName] = row;
    }

    const cellA1 = sheet.getRange(row, col).getA1Notation();
    preparedByCell[cellA1] = {
      userName: userName,
      series: series,
      row: row,
      col: col,
      top: value,
    };
  });

  if (errors.length > 0) {
    return { ok: false, error: "invalid top auth changes", failed: errors };
  }

  Object.keys(newUserRows).forEach(function (userName) {
    sheet.getRange(newUserRows[userName], TOP_AUTH_USER_COL).setValue(userName);
  });

  const clearCells = [];
  const cellsByValue = {};
  const prepared = Object.keys(preparedByCell).map(function (cellA1) {
    const change = preparedByCell[cellA1];
    if (change.top === null) {
      clearCells.push(cellA1);
    } else {
      const valueKey = String(change.top);
      if (!cellsByValue[valueKey]) cellsByValue[valueKey] = [];
      cellsByValue[valueKey].push(cellA1);
    }
    return change;
  });

  if (clearCells.length > 0) sheet.getRangeList(clearCells).clearContent();
  Object.keys(cellsByValue).forEach(function (valueKey) {
    sheet.getRangeList(cellsByValue[valueKey]).setValue(Number(valueKey));
  });

  return {
    ok: true,
    processed: prepared.length,
    clearedCount: clearCells.length,
    results: prepared,
  };
}

function exportTopAuth_() {
  const sheet = SpreadsheetApp.getActive().getSheetByName(SHEET_TOP_AUTH);
  if (!sheet || sheet.getLastRow() < 2 || sheet.getLastColumn() < 1) return {};

  const values = sheet.getDataRange().getValues();
  const headers = values[0] || [];
  const result = {};

  for (let row = 1; row < values.length; row++) {
    const userName = String(values[row][TOP_AUTH_USER_COL - 1] || "").trim();
    if (!userName) continue;
    result[userName] = {};

    for (let col = 0; col < headers.length; col++) {
      if (col === TOP_AUTH_USER_COL - 1) continue;
      const series = String(headers[col] || "").trim();
      if (!series) continue;
      const cell = values[row][col];
      if (cell === "" || cell === null) continue;
      const top = Math.floor(Number(cell));
      if (Number.isFinite(top) && top >= 0 && top <= 20) result[userName][series] = top;
    }
  }

  return result;
}

function clearTopAuthUser_(userName) {
  const sheet = SpreadsheetApp.getActive().getSheetByName(SHEET_TOP_AUTH);
  if (!sheet || sheet.getLastRow() < 2) return;
  const values = sheet.getRange(2, TOP_AUTH_USER_COL, sheet.getLastRow() - 1, 1).getDisplayValues();
  for (let index = 0; index < values.length; index++) {
    if (String(values[index][0] || "").trim() === userName) {
      sheet.getRange(index + 2, 1, 1, Math.max(sheet.getLastColumn(), TOP_AUTH_USER_COL)).clearContent();
      return;
    }
  }
}

function getAccountInfoSheet_() {
  // 入力履歴（操作ログ）と同じスプレッドシートに保存する。
  const ss = SpreadsheetApp.openById(LOG_SPREADSHEET_ID);
  let sheet = ss.getSheetByName(SHEET_ACCOUNT_INFO);
  if (!sheet) sheet = ss.insertSheet(SHEET_ACCOUNT_INFO);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, 3).setValues([["ユーザー名", "種別", "メインアカウント"]]);
  }
  return sheet;
}

function findAccountInfoRow_(sheet, userName) {
  if (sheet.getLastRow() < 2) return -1;
  const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getDisplayValues();
  for (let index = 0; index < values.length; index++) {
    if (String(values[index][0] || "").trim() === userName) return index + 2;
  }
  return -1;
}

function upsertAccountInfo_(userName, accountType, mainUserName) {
  if (!userName) return { ok: false, error: "empty userName" };
  if (findUserRow_(userName) < 0) return { ok: false, error: "user not found" };
  if (accountType !== "main" && accountType !== "sub") {
    return { ok: false, error: "invalid accountType" };
  }

  if (accountType === "sub") {
    if (!mainUserName) return { ok: false, error: "empty mainUserName" };
    if (mainUserName === userName) return { ok: false, error: "main account must be another user" };
    if (findUserRow_(mainUserName) < 0) return { ok: false, error: "main user not found" };
    const accountInfo = exportAccountInfo_();
    if (Object.keys(accountInfo).some(function (name) {
      return accountInfo[name].accountType === "sub" && accountInfo[name].mainUserName === userName;
    })) {
      return { ok: false, error: "紐づいているサブアカウントがあります。先にすべての紐づけを外してから変更してください。" };
    }
    if (accountInfo[mainUserName] && accountInfo[mainUserName].accountType === "sub") {
      return { ok: false, error: "sub account cannot be selected as main" };
    }
  } else {
    mainUserName = "";
  }

  const sheet = getAccountInfoSheet_();
  let row = findAccountInfoRow_(sheet, userName);
  if (row < 0) row = Math.max(2, sheet.getLastRow() + 1);
  sheet.getRange(row, 1, 1, 3).setValues([[
    userName,
    accountType === "main" ? "メイン" : "サブ",
    mainUserName,
  ]]);

  return {
    ok: true,
    userName: userName,
    accountType: accountType,
    mainUserName: mainUserName,
  };
}

function exportAccountInfo_() {
  const sheet = SpreadsheetApp.openById(LOG_SPREADSHEET_ID).getSheetByName(SHEET_ACCOUNT_INFO);
  if (!sheet || sheet.getLastRow() < 2) return {};
  const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 3).getDisplayValues();
  const result = {};

  values.forEach(function (row) {
    const userName = String(row[0] || "").trim();
    const typeLabel = String(row[1] || "").trim();
    if (!userName || (typeLabel !== "メイン" && typeLabel !== "サブ")) return;
    result[userName] = {
      accountType: typeLabel === "メイン" ? "main" : "sub",
      mainUserName: typeLabel === "サブ" ? String(row[2] || "").trim() : "",
    };
  });

  return result;
}

function clearAccountInfoUser_(userName) {
  const sheet = SpreadsheetApp.openById(LOG_SPREADSHEET_ID).getSheetByName(SHEET_ACCOUNT_INFO);
  if (!sheet) return;
  const row = findAccountInfoRow_(sheet, userName);
  if (row > 0) sheet.getRange(row, 1, 1, 3).clearContent();
}

function deleteUserWithLog_(body, deletionId) {
  const userName = String(body.userName || "").trim();
  const progress = { row: null, completed: "なし", stage: "入力確認", id: deletionId };
  try {
    logAction_({
      timestamp: Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss"),
      userName: userName,
      operation: "ユーザー削除（開始）",
      detail: "処理ID: " + deletionId,
      page: "home",
      userAgent: body.userAgent || "",
    });
    SpreadsheetApp.flush();
  } catch (error) {
    console.error("deleteUser " + deletionId + " 開始ログの保存に失敗: " + String(error));
  }
  let result;
  try {
    result = deleteUser_(userName, progress);
  } catch (error) {
    result = { ok: false, error: "削除処理を完了できませんでした。一部変更されている可能性があります。詳細: " + String(error) };
  }
  try {
    logAction_({
      timestamp: body.timestamp || Utilities.formatDate(new Date(), "Asia/Tokyo", "yyyy/MM/dd HH:mm:ss"),
      userName: userName,
      operation: result.ok ? "ユーザー削除（成功）" : "ユーザー削除（失敗）",
      detail: [
        "処理ID: " + deletionId,
        result.ok ? userName + " を削除" : result.error,
        "対象行: " + (progress.row || "未特定"),
        "最後に完了した工程: " + progress.completed,
        "失敗した工程: " + (result.ok ? "なし" : progress.stage),
      ].join(" / "),
      page: "home",
      userAgent: body.userAgent || "",
    });
  } catch (error) {
    console.error("削除ログの保存に失敗:", error);
    result.logSaved = false;
    if (!result.ok) result.error += "（操作ログも保存できませんでした）";
  }
  return result;
}

function deleteUser_(userName, progress) {
  function start(stage) {
    progress.stage = stage;
    console.info("deleteUser " + progress.id + " 工程開始: " + stage);
  }
  function done() {
    progress.completed = progress.stage;
  }
  if (!userName) return { ok: false, error: "empty userName" };
  done();

  start("ユーザー行の検索");
  const row = findUserRow_(userName);
  if (row < 0) return { ok: false, error: "user not found" };
  progress.row = row;
  done();

  start("所持設計図シートの取得");
  const sh = getOwnedSheet_();
  done();
  start("マスターデータの取得");
  const master = getMasterEntries_();
  done();

  start("ユーザー名の消去");
  sh.getRange(row, USER_COL).clearContent();
  SpreadsheetApp.flush();
  done();

  // マスターにある列のみ初期化する。2行目がPtの列は空欄、モデル列は「-」。
  start("所持データ・技術Ptの初期化");
  master.forEach(function (entry) {
    const col = letterToColumn_(entry.colLetter);
    if (col < 4 || col > sh.getLastColumn()) return;

    const isPtColumn = String(sh.getRange(2, col).getDisplayValue()).trim() === "Pt";
    if (isPtColumn) {
      sh.getRange(row, col).clearContent();
    } else {
      sh.getRange(row, col).setValue("-");
    }
  });

  SpreadsheetApp.flush();
  done();
  start("未使用Ptの列検索・消去");
  const unusedPtColumns = findUnusedPtColumns_(sh);
  UNUSED_CLASSES.forEach(function (cls) {
    const col = unusedPtColumns[cls];
    if (col) sh.getRange(row, col).clearContent();
  });

  SpreadsheetApp.flush();
  done();
  start("TOP認証の消去");
  clearTopAuthUser_(userName);
  SpreadsheetApp.flush();
  done();
  start("アカウント情報の消去");
  clearAccountInfoUser_(userName);
  SpreadsheetApp.flush();
  done();

  return { ok: true, deletedRow: row };
}

function export_() {
  const sh = getOwnedSheet_();
  const master = getMasterEntries_();
  const numUsers = USER_ROW_END - USER_ROW_START + 1;
  const lastCol = sh.getLastColumn();
  const values = sh.getRange(USER_ROW_START, 1, numUsers, lastCol).getValues();
  const headers = sh.getRange(2, 1, 1, lastCol).getDisplayValues()[0];

  const colToName = {};
  master.forEach(function (entry) {
    colToName[letterToColumn_(entry.colLetter)] = entry.name;
  });

  const users = {};
  const seriesPointsByUser = {};
  const unusedPointsByUser = {};
  const topAuthByUser = exportTopAuth_();
  const accountInfoByUser = exportAccountInfo_();
  const unusedPtColumns = findUnusedPtColumns_(sh);

  for (let r = 0; r < numUsers; r++) {
    const row = values[r];
    const userName = String(row[USER_COL - 1] || "").trim();
    if (!userName) continue;

    users[userName] = [];
    seriesPointsByUser[userName] = {};
    unusedPointsByUser[userName] = {};

    UNUSED_CLASSES.forEach(function (cls) {
      const col = unusedPtColumns[cls];
      unusedPointsByUser[userName][cls] = col ? toNumberOrZero_(row[col - 1]) : 0;
    });

    for (let col = 4; col <= lastCol; col++) {
      const name = colToName[col];
      if (!name) continue;

      const cell = row[col - 1];
      if (cell === "" || cell === null) continue;

      if (String(cell).trim() === "◯") {
        users[userName].push({ name: name, type: "小型艦" });
        continue;
      }

      // 数値はシリーズPt列だけを出力する。「-」を0として出力しない。
      const isPtColumn = String(headers[col - 1] || "").trim() === "Pt";
      if (isPtColumn) {
        const n = Number(cell);
        if (Number.isFinite(n)) seriesPointsByUser[userName][name] = n;
      }
    }
  }

  return {
    users: users,
    seriesPointsByUser: seriesPointsByUser,
    unusedPointsByUser: unusedPointsByUser,
    topAuthByUser: topAuthByUser,
    accountInfoByUser: accountInfoByUser,
  };
}

function logAction_(body) {
  const logSs = SpreadsheetApp.openById(LOG_SPREADSHEET_ID);
  const sheet = logSs.getSheetByName(LOG_SHEET_NAME) || logSs.insertSheet(LOG_SHEET_NAME);

  if (sheet.getLastRow() === 0) {
    sheet.appendRow(["日時", "ユーザー名", "操作", "内容", "ページ", "UserAgent"]);
  }

  sheet.appendRow([
    body.timestamp || new Date(),
    body.userName || "",
    body.operation || "",
    body.detail || "",
    body.page || "",
    body.userAgent || "",
  ]);

  return { ok: true };
}

function getUserHistory_(userName, requestedLimit) {
  if (!userName) return { ok: false, error: "empty userName" };

  const limit = Math.max(1, Math.min(100, Number(requestedLimit) || 50));
  const logSs = SpreadsheetApp.openById(LOG_SPREADSHEET_ID);
  const sheet = logSs.getSheetByName(LOG_SHEET_NAME);
  if (!sheet || sheet.getLastRow() < 2) return { ok: true, history: [] };

  const lastRow = sheet.getLastRow();
  const values = sheet.getRange(2, 1, lastRow - 1, 4).getDisplayValues();
  const history = [];

  for (let i = values.length - 1; i >= 0 && history.length < limit; i--) {
    const rowUser = String(values[i][1] || "").trim();
    const detail = String(values[i][3] || "");
    const belongsToUser =
      rowUser === userName ||
      (rowUser === "複数ユーザー" && detail.indexOf(userName + " /") !== -1);
    if (!belongsToUser) continue;

    history.push({
      timestamp: String(values[i][0] || ""),
      operation: String(values[i][2] || ""),
      detail: detail,
    });
  }

  return { ok: true, history: history };
}

function getOwnedSheet_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(SHEET_OWNED);
  if (!sh) throw new Error("Sheet not found: " + SHEET_OWNED);
  return sh;
}

function getMasterSheet_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(SHEET_MASTER);
  if (!sh) throw new Error("Sheet not found: " + SHEET_MASTER);
  return sh;
}

function findUserRow_(userName) {
  const sh = getOwnedSheet_();
  const numRows = USER_ROW_END - USER_ROW_START + 1;
  const values = sh.getRange(USER_ROW_START, USER_COL, numRows, 1).getValues();

  for (let i = 0; i < values.length; i++) {
    if (String(values[i][0] || "").trim() === userName) {
      return USER_ROW_START + i;
    }
  }
  return -1;
}

function ensureUserRow_(userName) {
  const existingRow = findUserRow_(userName);
  if (existingRow > 0) return existingRow;

  const created = createUser_(userName);
  if (!created.ok) throw new Error(created.error || "failed to create user");
  return created.row;
}

function getMasterEntries_() {
  const sh = getMasterSheet_();
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return [];

  const values = sh
    .getRange(2, MASTER_NAME_COL, lastRow - 1, 2)
    .getDisplayValues();

  return values
    .map(function (row) {
      return {
        name: String(row[0] || "").trim(),
        colLetter: String(row[1] || "").trim().toUpperCase(),
      };
    })
    .filter(function (entry) {
      return entry.name && entry.colLetter;
    });
}

function findColLetterByName_(name) {
  const target = normalize_(name);
  const entries = getMasterEntries_();

  for (let i = 0; i < entries.length; i++) {
    if (normalize_(entries[i].name) === target) return entries[i].colLetter;
  }
  return "";
}

function parseNullablePoint_(value) {
  if (value === null || value === undefined || String(value).trim() === "") {
    return null;
  }

  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error("pt is not a number: " + value);
  return Math.max(0, Math.floor(n));
}

function toNumberOrZero_(value) {
  if (value === "" || value === null || value === undefined) return 0;
  const n = Number(String(value).trim());
  return Number.isFinite(n) ? n : 0;
}

function normalize_(value) {
  return String(value || "")
    .trim()
    .replace(/[‐‑‒–—−]/g, "-")
    .replace(/\s+/g, " ");
}

function letterToColumn_(letter) {
  const value = String(letter || "").trim().toUpperCase();
  let col = 0;
  for (let i = 0; i < value.length; i++) {
    col = col * 26 + value.charCodeAt(i) - 64;
  }
  return col;
}

function columnToLetter_(column) {
  let value = Math.floor(Number(column));
  if (!Number.isFinite(value) || value < 1) return "";
  let letter = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    letter = String.fromCharCode(65 + remainder) + letter;
    value = Math.floor((value - 1) / 26);
  }
  return letter;
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
