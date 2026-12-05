// 投递对账（PRD F-10）：招呼发出去之后，回头在聊天列表里找见没见过这条。
// 纯函数，不碰 DOM —— 页面读取在 dom.js，这里只做匹配与结论。
// 判「到了」的唯一依据：聊天列表里有一行的标题/公司对得上这条投递记录。
(function () {
  // 标题里常带括号补充（「前端工程师（急招）」）、空格、大小写差异，
  // 归一化之后再比，避免因为这些差异判成没到。
  function norm(s) {
    return String(s || "")
      .replace(/[（(][^）)]*[）)]/g, "")
      .replace(/\s+/g, "")
      .toLowerCase();
  }

  // 一条投递记录 vs 一行会话。命中返回命中的那一段（当证据），否则 null。
  function hitOf(delivered, row) {
    const d = delivered || {};
    const r = row || {};
    const rowText = norm(r.title) + "|" + norm(r.name) + "|" + norm(r.text);
    const title = norm(d.title);
    const company = norm(d.company);
    if (title && rowText.indexOf(title) !== -1) return d.title;
    if (company && company.length >= 2 && rowText.indexOf(company) !== -1) return d.company;
    return null;
  }

  // 同一岗位可能投过多次，只保留每条记录一次，结果按岗位去重。
  function matchDelivered(deliveredList, rows) {
    const rowsArr = rows || [];
    const seenJob = {};
    const results = [];
    (deliveredList || []).forEach(function (d) {
      if (!d) return;
      const key = (d.job && d.job.id) || d.jobId || "";
      if (key && seenJob[key]) return;
      const rec = {
        jobId: key,
        title: (d.job && d.job.title) || d.title || "",
        company: (d.job && d.job.company) || d.company || "",
        deliveredAt: d.at || "",
        reached: false,
        evidence: "",
      };
      for (let i = 0; i < rowsArr.length; i += 1) {
        const hit = hitOf(d.job || d, rowsArr[i]);
        if (hit) {
          rec.reached = true;
          rec.evidence = hit;
          break;
        }
      }
      if (key) seenJob[key] = true;
      results.push(rec);
    });
    return results;
  }

  function summarize(results) {
    const list = results || [];
    const reached = list.filter(function (r) { return r.reached; }).length;
    return {
      total: list.length,
      reached: reached,
      missing: list.length - reached,
      rate: list.length ? Math.round((reached / list.length) * 100) : 0,
    };
  }

  globalThis.JobPilotReconcile = {
    norm: norm,
    hitOf: hitOf,
    matchDelivered: matchDelivered,
    summarize: summarize,
  };
})();
