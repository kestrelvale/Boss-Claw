// F-01 简历入库：把简历原文解析成结构化字段。
// 原则：只收「文本里能逐字找到」的东西，猜不出来就留空。
// 留空最多让你多填一下；瞎填会让审核链拿着假事实去发消息。
(function () {
  const CITIES = [
    "北京", "上海", "深圳", "广州", "杭州", "成都", "南京", "武汉", "西安", "苏州",
    "长沙", "重庆", "天津", "合肥", "厦门", "郑州", "青岛", "宁波", "东莞", "佛山",
    "无锡", "大连", "福州", "济南", "珠海", "中山", "常州", "嘉兴", "南昌", "昆明",
  ];
  const EDU_ORDER = ["博士", "硕士", "研究生", "本科", "学士", "大专", "专科", "中专", "高中"];
  const SKILLS = [
    "java", "javascript", "typescript", "python", "golang", "go", "c++", "c#", "php",
    "ruby", "rust", "swift", "kotlin", "scala", "sql", "mysql", "postgresql", "redis",
    "kafka", "docker", "kubernetes", "react", "vue", "angular", "node", "spring",
    "django", "flask", "fastapi", "unity", "android", "ios", "linux", "git", "aws",
    "spark", "hadoop", "flink", "elasticsearch", "nginx", "rabbitmq", "prometheus",
    "grafana", "nacos", "tomcat", "mongodb", "grpc", "springboot", "springcloud",
  ];

  function firstMatch(text, res) {
    for (let i = 0; i < res.length; i++) {
      const m = text.match(res[i]);
      if (m) return m;
    }
    return null;
  }

  function clean(s) {
    return String(s || "").replace(/[ \t\u3000]+/g, " ").trim().replace(/[，,；;。]$/, "");
  }

  // 学历取最高：简历里写「本科」和「硕士」时不能取到前一个
  function pickEducation(text) {
    let best = -1;
    let out = "";
    EDU_ORDER.forEach(function (e, i) {
      if (text.indexOf(e) !== -1 && (best === -1 || i < best)) {
        best = i;
        out = e === "研究生" ? "硕士" : e === "学士" ? "本科" : e === "专科" ? "大专" : e;
      }
    });
    return out;
  }

  function pickYears(text) {
    const m = firstMatch(text, [
      /(\d{1,2})\s*年(?:以上)?(?:的)?[^\n。；;，,]{0,10}经验/,
      /经验[:：]?\s*(\d{1,2})\s*年/,
      /工作年限[:：]?\s*(\d{1,2})\s*年/,
    ]);
    if (!m) return "";
    const n = Number(m[1]);
    return Number.isFinite(n) && n >= 0 && n <= 40 ? String(n) : "";
  }

  function pickSalary(text) {
    const m = firstMatch(text, [
      /(\d{1,3})\s*[-~－—到至]\s*(\d{1,3})\s*[kK千]/,
      /(?:期望薪资|期望月薪|薪资要求|期望待遇)[:：]?\s*([^\n，,；;]{2,20})/,
    ]);
    if (!m) return "";
    return m[2] !== undefined ? m[1] + "-" + m[2] + "K" : clean(m[1]);
  }

  function pickCity(text) {
    const labelled = firstMatch(text, [
      /(?:期望城市|意向城市|现居|所在地|目前城市)[:：]?\s*([\u4e00-\u9fa5]{2,8})/,
    ]);
    if (labelled) {
      const hit = CITIES.filter(function (c) { return labelled[1].indexOf(c) !== -1; })[0];
      if (hit) return hit;
    }
    const hit = CITIES.filter(function (c) { return text.indexOf(c) !== -1; })[0];
    return hit || "";
  }

  function pickDirection(text) {
    const m = firstMatch(text, [
      /(?:求职意向|期望职位|目标岗位|应聘职位|意向岗位)[:：]?\s*([^\n，,；;]{2,30})/,
    ]);
    if (m) return clean(m[1]);
    const line = text.split("\n").map(clean).filter(function (l) {
      return /(工程师|产品经理|设计师|运营|分析师|架构师|开发|主管|经理)/.test(l) && l.length <= 20;
    })[0];
    return line || "";
  }

  function pickName(text) {
    const m = text.match(/(?:姓\s*名|名字)[:：]?\s*([\u4e00-\u9fa5]{2,4})/);
    if (m) return m[1];
    const head = text.split("\n").slice(0, 6).map(clean).filter(Boolean);
    const cand = head.filter(function (l) { return /^[\u4e00-\u9fa5]{2,4}$/.test(l); })[0];
    return cand || "";
  }

  function pickAvailable(text) {
    const m = text.match(/(随时到岗|随时入职|一周内到岗|两周内入职|一个月内到岗|一个月内入职|\d{1,2}\s*周内(?:到岗|入职)?)/);
    return m ? clean(m[1]).replace(/(到岗|入职)$/, "") : "";
  }

  function pickRemote(text) {
    if (/(不(?:考虑|接受|支持)远程|仅限坐班|必须坐班)/.test(text)) return false;
    if (/远程|remote/i.test(text)) return true;
    return null;
  }

  function pickPortfolio(text) {
    const urls = text.match(/https?:\/\/[^\s）)】"'，,]+/g) || [];
    const pref = urls.filter(function (u) { return /(github|gitee|gitlab|portfolio|\.dev|\.me|\.io)/i.test(u); });
    return (pref[0] || urls[0] || "").replace(/[.)]+$/, "");
  }

  function pickSkills(text) {
    const lower = text.toLowerCase();
    const out = [];
    SKILLS.forEach(function (s) {
      if (out.length >= 15) return;
      const re = new RegExp("(^|[^a-z0-9+#])" + s.replace(/[+#]/g, "\\$&") + "($|[^a-z0-9+#])", "i");
      if (re.test(lower) && out.indexOf(s === "go" || s === "golang" ? "Go" : s) === -1) {
        out.push(s === "javascript" ? "JavaScript" : s === "typescript" ? "TypeScript" : s.charAt(0).toUpperCase() + s.slice(1));
      }
    });
    return out;
  }

  // 亮点：带数字的结果句，审核链和评分都用得上
  function pickHighlights(text) {
    return text.split("\n").map(clean).filter(function (l) {
      return l.length >= 10 && l.length <= 90 && /(负责|主导|搭建|优化|提升|降低|重构|上线|从\s*\d|\d+\s*%|\d+\s*(万|w|k|qps|ms|人|次))/.test(l);
    }).slice(0, 6);
  }

  function parseProfile(text) {
    const t = String(text || "").replace(/\r/g, "");
    return {
      name: pickName(t),
      years: pickYears(t),
      education: pickEducation(t),
      city: pickCity(t),
      direction: pickDirection(t),
      expected_salary: pickSalary(t),
      available_from: pickAvailable(t),
      remote: pickRemote(t),
      portfolio_url: pickPortfolio(t),
      skills: pickSkills(t),
      highlights: pickHighlights(t),
    };
  }

  // 只补空，不覆盖用户手填的值 —— 手填的优先
  function mergeProfile(parsed, current) {
    const prof = Object.assign({}, current || {});
    const filled = [];
    ["name", "years", "education", "city", "direction", "expected_salary", "available_from", "portfolio_url"].forEach(function (k) {
      const has = prof[k] !== undefined && prof[k] !== null && String(prof[k]).trim() !== "";
      if (!has && parsed[k]) {
        prof[k] = parsed[k];
        filled.push(k);
      }
    });
    if (prof.remote === null || prof.remote === undefined) {
      if (parsed.remote !== null) { prof.remote = parsed.remote; filled.push("remote"); }
    }
    return { profile: prof, filled: filled, skills: parsed.skills, highlights: parsed.highlights };
  }

  function xmlToText(xml) {
    return xml
      .replace(/<w:tab\/>/g, "\t")
      .replace(/<\/w:p>/g, "\n")
      .replace(/<w:br\/>/g, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  // .docx 就是个 zip。解开中央目录，只取 word/document.xml，用浏览器自带的
  // DecompressionStream 解压 —— 不引第三方库，也不上传任何东西。
  async function docxText(buf) {
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf);
    let eocd = -1;
    const floor = Math.max(0, u8.length - 65558);
    for (let i = u8.length - 22; i >= floor; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("docx_bad_zip");
    const count = dv.getUint16(eocd + 10, true);
    let off = dv.getUint32(eocd + 16, true);
    for (let k = 0; k < count; k++) {
      if (dv.getUint32(off, true) !== 0x02014b50) break;
      const method = dv.getUint16(off + 10, true);
      const csize = dv.getUint32(off + 20, true);
      const nameLen = dv.getUint16(off + 28, true);
      const extraLen = dv.getUint16(off + 30, true);
      const commentLen = dv.getUint16(off + 32, true);
      const localOff = dv.getUint32(off + 42, true);
      const name = new TextDecoder().decode(u8.subarray(off + 46, off + 46 + nameLen));
      if (name === "word/document.xml") {
        const lNameLen = dv.getUint16(localOff + 26, true);
        const lExtraLen = dv.getUint16(localOff + 28, true);
        const start = localOff + 30 + lNameLen + lExtraLen;
        const data = u8.subarray(start, start + csize);
        if (method === 0) return xmlToText(new TextDecoder().decode(data));
        const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        return xmlToText(await new Response(stream).text());
      }
      off += 46 + nameLen + extraLen + commentLen;
    }
    throw new Error("docx_no_document_xml");
  }

  async function fileText(file) {
    const name = String((file && file.name) || "").toLowerCase();
    if (/\.(txt|md|markdown|csv)$/.test(name)) return await file.text();
    if (/\.docx$/.test(name)) return await docxText(await file.arrayBuffer());
    if (/\.doc$/.test(name)) throw new Error("doc_unsupported");
    if (/\.pdf$/.test(name)) throw new Error("pdf_unsupported");
    return await file.text();
  }

  globalThis.JobPilotResume = {
    CITIES: CITIES,
    SKILLS: SKILLS,
    parseProfile: parseProfile,
    mergeProfile: mergeProfile,
    pickEducation: pickEducation,
    pickSalary: pickSalary,
    fileText: fileText,
    docxText: docxText,
    xmlToText: xmlToText,
  };
})();
