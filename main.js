const siteBaseUrl = "https://www.hanime123.one";
const sourceName = "Hanime1";
const userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// 站点目前没有 Cloudflare 验证，直连即可；被拦截时再走能执行页面脚本的中转。
const relayBaseUrl = "https://r.jina.ai/";
const siteHosts = ["hanime123.one", "www.hanime123.one"];
const mediaHosts = ["www.hanime123.one", "hanime123.one", "vdownload.hembed.com"];
const bodyLimit = 8 * 1024 * 1024;
const directTimeoutMs = 15000;
const relayTimeoutMs = 45000;
const directModeTtlMs = 10 * 60 * 1000;
const relayModeTtlMs = 30 * 60 * 1000;
const modeCacheKey = "access-mode";

let accessMode = "";

function attr(node, name) {
  return node && node.attrs ? node.attrs[name] || "" : "";
}

function hasClass(node, name) {
  return attr(node, "class").split(/\s+/).includes(name);
}

function select(root, matches) {
  const found = [];
  const pending = root ? [root] : [];
  while (pending.length > 0) {
    const node = pending.pop();
    if (matches(node)) {
      found.push(node);
    }
    const children = node.children || [];
    for (let index = children.length - 1; index >= 0; index--) {
      pending.push(children[index]);
    }
  }
  return found;
}

function text(node) {
  if (!node || node.tag === "script" || node.tag === "style") {
    return "";
  }
  return (node.text || "") + (node.children || []).map(text).join("");
}

function clean(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function httpUrl(raw, base) {
  if (typeof raw !== "string" || raw.trim() === "" || raw.length > 8192) {
    return null;
  }
  try {
    const parsed = host.parseUrl(host.resolveUrl(base || siteBaseUrl + "/", raw.trim()));
    return (parsed.scheme === "https" || parsed.scheme === "http") && parsed.hostname && !parsed.userInfo ? parsed : null;
  } catch (error) {
    return null;
  }
}

function siteUrl(raw, base) {
  const parsed = httpUrl(raw, base);
  return parsed && parsed.scheme === "https" && (!parsed.port || parsed.port === "443") &&
    siteHosts.indexOf(String(parsed.hostname).toLowerCase()) >= 0 ? parsed : null;
}

function mediaUrl(raw) {
  const parsed = httpUrl(raw);
  if (!parsed || parsed.scheme !== "https" || (parsed.port && parsed.port !== "443")) {
    return null;
  }
  const hostname = String(parsed.hostname).toLowerCase();
  return mediaHosts.indexOf(hostname) >= 0 && /\.mp4$/i.test(parsed.path) ? parsed : null;
}

function queryValue(query, name) {
  for (const part of String(query || "").split("&")) {
    const separator = part.indexOf("=");
    try {
      const key = decodeURIComponent((separator < 0 ? part : part.slice(0, separator)).replace(/\+/g, " "));
      if (key === name) {
        return decodeURIComponent((separator < 0 ? "" : part.slice(separator + 1)).replace(/\+/g, " "));
      }
    } catch (error) {
      return "";
    }
  }
  return "";
}

function numericId(value) {
  return typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value);
}

function videoId(raw) {
  const parsed = siteUrl(raw);
  const id = parsed && parsed.path === "/watch" ? queryValue(parsed.query, "v") : "";
  return numericId(id) ? id : "";
}

function watchUrl(id) {
  if (!numericId(id)) {
    throw new Error("Hanime1 视频 ID 无效");
  }
  return siteBaseUrl + "/watch?v=" + id;
}

function knownGenres() {
  const stored = host.cacheGet("genres");
  if (!stored) {
    return [];
  }
  try {
    const list = JSON.parse(stored);
    return Array.isArray(list) ? list : [];
  } catch (error) {
    return [];
  }
}

function rememberGenres(list) {
  try {
    host.cacheSet("genres", JSON.stringify(list), 86400000);
  } catch (error) {
    /* 缓存失败不影响分类 */
  }
}

function genreName(category) {
  if (typeof category !== "string" || category.length > 800) {
    return "";
  }
  let value = category;
  if (value.startsWith("genre:")) {
    value = value.slice(6);
  } else if (value.startsWith("tag:")) {
    value = value.slice(4);
  }
  for (let round = 0; round < 2 && value.indexOf("%") >= 0; round++) {
    let next = value;
    try {
      next = decodeURIComponent(value);
    } catch (error) {
      break;
    }
    if (next === value) {
      break;
    }
    value = next;
  }
  value = value.trim();
  if (value === "" || value.length > 80 || /[\x00-\x1f\x7f]/.test(value)) {
    return "";
  }
  return value;
}

function validCategory(category) {
  return category === "" || genreName(category) !== "";
}

function isChallenge(response) {
  if (response.blocked === true) {
    return true;
  }
  const body = String(response.body || "");
  return body.indexOf("_cf_chl_opt") >= 0 || /<title>\s*just a moment/i.test(body);
}

function requestText(address, headers, timeout) {
  return host.fetch({
    method: "GET",
    url: address,
    headers: headers,
    timeoutMs: timeout,
    limit: bodyLimit,
    followRedirects: true,
    anyStatus: true,
  });
}

function directHtml(address) {
  const response = requestText(address, { "Accept-Language": "zh-CN,zh;q=0.9", "User-Agent": userAgent }, directTimeoutMs);
  if (response.status !== 200 || isChallenge(response)) {
    return "";
  }
  return String(response.body || "");
}

function relayHtml(address, noCache) {
  const headers = { "x-return-format": "html", "accept": "text/html", "user-agent": userAgent };
  if (noCache === true) {
    headers["x-no-cache"] = "true";
  }
  let response = null;
  let failure = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (attempt > 1) {
      host.sleep(700);
    }
    try {
      response = requestText(relayBaseUrl + address, headers, relayTimeoutMs);
    } catch (error) {
      response = null;
      failure = "Hanime1 中转服务连接失败：" + clean(error && error.message ? error.message : error);
      continue;
    }
    if (response.status === 200) {
      break;
    }
    if (response.status === 429) {
      throw new Error("Hanime1 中转服务请求过多，请稍后重试");
    }
    if (response.status < 500) {
      throw new Error("Hanime1 中转服务返回 HTTP " + response.status);
    }
    failure = "Hanime1 中转服务返回 HTTP " + response.status;
  }
  if (!response || response.status !== 200) {
    throw new Error(failure || "Hanime1 中转服务没有返回网页");
  }
  const html = String(response.body || "");
  if (html.indexOf("<html") < 0) {
    throw new Error("Hanime1 中转服务没有返回网页");
  }
  return html;
}

function cachedMode() {
  if (accessMode) {
    return accessMode;
  }
  const stored = host.cacheGet(modeCacheKey);
  if (stored === "direct" || stored === "relay") {
    accessMode = stored;
  }
  return accessMode;
}

function rememberMode(value, ttl) {
  accessMode = value;
  host.cacheSet(modeCacheKey, value, ttl);
}

function loadHtml(address, noCache) {
  const known = cachedMode();
  if (known !== "relay") {
    let html = "";
    try {
      html = directHtml(address);
    } catch (error) {
      html = "";
    }
    if (html) {
      if (known !== "direct") {
        rememberMode("direct", directModeTtlMs);
      }
      return html;
    }
    host.log("Hanime1 直连被拦截或不可用，改用中转");
  }
  rememberMode("relay", relayModeTtlMs);
  return relayHtml(address, noCache);
}

function loadPage(address, noCache) {
  return host.parseHtml(loadHtml(address, noCache));
}

function readGenreEntries(root) {
  const found = [];
  const seen = new Set();
  for (const anchor of select(root, (node) => node.tag === "a" &&
    (hasClass(node, "nav-desktop-items") || hasClass(node, "home-genre-tabs")))) {
    const parsed = siteUrl(attr(anchor, "href"));
    const genre = parsed && parsed.path === "/search" ? queryValue(parsed.query, "genre") : "";
    if (genre === "" || seen.has(genre)) {
      continue;
    }
    seen.add(genre);
    found.push({ id: "genre:" + encodeURIComponent(genre), name: genre, href: parsed.href });
  }
  return found;
}

function categories(force) {
  const root = loadPage(siteBaseUrl + "/search", force === true);
  const entries = readGenreEntries(root);
  if (entries.length === 0) {
    throw new Error("Hanime1 未返回可识别的分类，请确认页面结构或访问权限");
  }
  rememberGenres(entries);
  return entries.map((entry) => ({ id: entry.id, name: entry.name }));
}

function genreHref(genre) {
  const known = knownGenres();
  for (let index = 0; index < known.length; index++) {
    if (known[index].name === genre && known[index].href) {
      return known[index].href;
    }
  }
  try {
    const entries = readGenreEntries(loadPage(siteBaseUrl + "/search", false));
    rememberGenres(entries);
    for (let index = 0; index < entries.length; index++) {
      if (entries[index].name === genre) {
        return entries[index].href;
      }
    }
  } catch (error) {
    /* 取站点链接失败时保持原地址 */
  }
  return "";
}

function genreCandidates(genre) {
  const known = knownGenres();
  const names = [];
  for (let index = 0; index < known.length; index++) {
    const name = known[index].name;
    if (!name || name === genre) {
      continue;
    }
    if (genre.indexOf(name) === 0 || name.indexOf(genre) === 0) {
      names.push(name);
    }
  }
  names.sort((left, right) => right.length - left.length);
  return names.slice(0, 2);
}

function drama(id, title, cover, intro) {
  return {
    id: host.dramaId(id), source: host.source, sourceId: id,
    title, name: title, cover, coverUrl: cover, intro: intro || "", desc: intro || "",
    channelName: sourceName, totalEpisode: 1, episodeCount: 1,
  };
}

function coverUrl(raw) {
  const parsed = httpUrl(raw);
  return parsed ? parsed.href : "";
}

function normalizeTitle(value) {
  let text = clean(value);
  text = text.replace(/[\[【(（]\s*(?:中文字幕|字幕|中文|無修正|无修正|無碼|无码|高清|完整版|English\s*Sub(?:titles)?|Sub(?:bed)?|Uncen(?:sored)?)\s*[\]】)）]/gi, " ");
  return text.replace(/[\s\u3000]+/g, "").toLowerCase();
}

function stripTitleTags(value) {
  return clean(String(value || "").replace(/[\[【(（]\s*(?:中文字幕|字幕|中文|無修正|无修正|無碼|无码|高清|完整版|English\s*Sub(?:titles)?|Sub(?:bed)?|Uncen(?:sored)?)\s*[\]】)）]/gi, " "));
}

function parseTitle(rawTitle) {
  const original = clean(rawTitle);
  if (original === "") {
    return { base: "", episode: 0 };
  }
  let match = /第\s*(\d{1,4})\s*[話话集回]/.exec(original);
  if (match) {
    return { base: clean(stripTitleTags(original.slice(0, match.index))), episode: Number(match[1]) };
  }
  let text = stripTitleTags(original).replace(/[\s\-_·.、~～:：]+$/, "");
  text = text.replace(/[\s\-_·.、]*(?:中文字幕|無修正|无修正|無碼|无码|高清|字幕|中文)\s*$/i, "");
  match = /[\[【(（]\s*(\d{1,4})\s*[\]】)）]\s*$/.exec(text);
  if (match) {
    return { base: clean(text.slice(0, match.index)), episode: Number(match[1]) };
  }
  match = /(?:^|[\s\-_·.、])(?:EP?|Ep|ep|Vol|vol)\.?\s*(\d{1,4})\s*$/.exec(text);
  if (match) {
    return { base: clean(text.slice(0, match.index)), episode: Number(match[1]) };
  }
  match = /^(.*?)[\s\-_·.、]*(\d{1,4})\s*$/.exec(text);
  if (match) {
    const base = clean(match[1]).replace(/[\s\-_·.、]+$/, "");
    const episode = Number(match[2]);
    if (base !== "" && episode > 0 && episode <= 999 && base.length >= 2) {
      const key = normalizeTitle(base);
      if (["part","vol","volume","ep","episode","chapter","ch","day","days","no","no.","file","video"].indexOf(key) < 0) {
        return { base, episode };
      }
    }
  }
  return { base: original, episode: 0 };
}
function seriesIdOf(base) {
  return "series:" + encodeURIComponent(base);
}

function groupSeries(current, context) {
  const all = current.concat(context || []);
  const byKey = {};
  for (const item of all) {
    const parsed = parseTitle(item.title);
    if (parsed.episode <= 0) {
      continue;
    }
    const key = normalizeTitle(parsed.base);
    if (key === "") {
      continue;
    }
    let group = byKey[key];
    if (!group) {
      group = { base: parsed.base, count: 0, maxEpisode: 0, latest: item, episodes: {} };
      byKey[key] = group;
    }
    group.count++;
    if (!group.episodes[parsed.episode]) {
      group.episodes[parsed.episode] = item;
    }
    if (parsed.episode >= group.maxEpisode) {
      group.maxEpisode = parsed.episode;
      group.latest = item;
      group.base = parsed.base;
    }
  }
  const merged = [];
  const emitted = new Set();
  for (const item of current) {
    const parsed = parseTitle(item.title);
    const key = parsed.episode > 0 ? normalizeTitle(parsed.base) : "";
    const group = key !== "" ? byKey[key] : null;
    if (!group || group.count < 2) {
      merged.push(item);
      continue;
    }
    if (emitted.has(key)) {
      continue;
    }
    emitted.add(key);
    const collection = drama(seriesIdOf(group.base), group.base, group.latest.cover, "");
    collection.totalEpisode = group.maxEpisode;
    collection.episodeCount = group.maxEpisode;
    merged.push(collection);
  }
  return merged;
}
function findSeriesEpisodes(base) {
  const episodes = {};
  const target = normalizeTitle(base);
  for (let page = 1; page <= 3; page++) {
    let result = null;
    try {
      result = parseListing(page, searchAddress({ query: base }, page), { query: base }, false);
    } catch (error) {
      break;
    }
    for (const item of result.items) {
      const parsed = parseTitle(item.title);
      if (parsed.episode <= 0 || normalizeTitle(parsed.base) !== target) {
        continue;
      }
      if (!episodes[parsed.episode]) {
        episodes[parsed.episode] = item;
      }
    }
    if (!result.hasMore || Object.keys(episodes).length > 300) {
      break;
    }
  }
  return Object.keys(episodes)
    .map((key) => Number(key))
    .sort((left, right) => left - right)
    .map((episode) => ({ episode, item: episodes[episode] }));
}

function seriesDetail(sourceId) {
  let base = "";
  try {
    base = decodeURIComponent(String(sourceId).replace(/^series:/, ""));
  } catch (error) {
    base = "";
  }
  if (base === "") {
    throw new Error("Hanime1 合集信息无效");
  }
  const episodes = findSeriesEpisodes(base);
  if (episodes.length === 0) {
    throw new Error("Hanime1 合集「" + base + "」没有找到可播放的集数");
  }
  const chapters = [];
  let cover = "";
  for (const entry of episodes) {
    const item = entry.item;
    if (!cover && item.cover) {
      cover = item.cover;
    }
    chapters.push({
      id: host.chapterId(sourceId, String(entry.episode)),
      source: host.source,
      title: clean(item.title) || "第 " + entry.episode + " 集",
      currentEpisode: entry.episode,
      videoUrl: watchUrl(item.sourceId),
      referer: siteBaseUrl + "/",
    });
  }
  const latest = episodes[episodes.length - 1];
  if (!cover) {
    cover = latest.item.cover;
  }
  const result = drama(sourceId, base, cover, "");
  result.totalEpisode = latest.episode;
  result.episodeCount = latest.episode;
  return { drama: result, chapters };
}
function searchAddress(params, page) {
  const query = Object.assign({}, params, { page: String(page) });
  return siteBaseUrl + "/search?" + Object.keys(query)
    .map((key) => encodeURIComponent(key) + "=" + encodeURIComponent(query[key])).join("&");
}

function withPage(href, page) {
  const parsed = siteUrl(href);
  if (!parsed) {
    return "";
  }
  const query = parsed.query ? parsed.query + "&" : "";
  return siteBaseUrl + parsed.path + "?" + query + "page=" + encodeURIComponent(String(page));
}

function listing(page, params) {
  return parseListing(page, searchAddress(params, page), params, false);
}

function parseListing(page, address, params, noCache) {
  if (!Number.isInteger(page) || page < 1 || page > 100000) {
    throw new Error("Hanime1 页码无效");
  }
  const root = loadPage(address, noCache === true);
  const scope = select(root, (node) => attr(node, "id") === "home-rows-wrapper" && hasClass(node, "search-rows-wrapper"))[0];
  if (!scope) {
    throw new Error("Hanime1 未返回搜索列表，请确认页面结构或访问权限");
  }
  const items = [];
  const seen = new Set();
  const cards = select(scope, (node) => hasClass(node, "video-item-container") ||
    (node.tag === "a" && (node.children || []).some((child) => hasClass(child, "home-rows-videos-div") && hasClass(child, "search-videos"))));
  for (const card of cards) {
    const portrait = card.tag === "a";
    const anchor = portrait ? card : select(card, (node) => node.tag === "a" && hasClass(node, "video-link") && videoId(attr(node, "href")) !== "")[0];
    const id = videoId(attr(anchor, "href"));
    if (id === "" || seen.has(id)) {
      continue;
    }
    const titleNode = select(anchor, (node) => hasClass(node, portrait ? "home-rows-videos-title" : "title"))[0];
    const title = clean(text(titleNode)) || clean(attr(card, "title"));
    if (!title) {
      throw new Error("Hanime1 视频卡片缺少标题，请确认页面结构");
    }
    const image = select(anchor, (node) => node.tag === "img" && (portrait || hasClass(node, "main-thumb")))[0];
    const cover = coverUrl(attr(image, "data-src")) || coverUrl(attr(image, "data-original")) || coverUrl(attr(image, "src"));
    seen.add(id);
    items.push(drama(id, title, cover));
  }
  let hasMore = false;
  for (const anchor of select(root, (node) => node.tag === "a" && hasClass(node, "page-link"))) {
    const parsed = siteUrl(attr(anchor, "href"), address);
    if (!parsed || parsed.path !== "/search" ||
      queryValue(parsed.query, "query") !== (params.query || "") ||
      queryValue(parsed.query, "genre") !== (params.genre || "")) {
      continue;
    }
    const next = queryValue(parsed.query, "page");
    if (/^[1-9][0-9]{0,5}$/.test(next) && Number(next) > page) {
      hasMore = true;
    }
  }
  if (items.length === 0 && (hasMore || select(scope, (node) => node.tag === "a" && videoId(attr(node, "href")) !== "").length > 0)) {
    throw new Error("Hanime1 列表中存在视频或下一页，但未解析到有效卡片");
  }
  return { items, hasMore };
}

function catalogPage(page, category) {
  const label = category === "" ? "全部" : category;
  try {
    if (!validCategory(category)) {
      throw new Error("Hanime1 分类无效");
    }
    const genre = category === "" ? "" : genreName(category);
    const params = genre === "" ? {} : { genre };
    let usedParams = params;
    const primary = searchAddress(params, page);
    let result = parseListing(page, primary, params, false);
    if (result.items.length === 0 && page === 1) {
      host.log("Hanime1 分类 " + label + " 首次取到 0 条，跳过中转缓存重试");
      const fresh = parseListing(page, primary, params, true);
      if (fresh.items.length > 0) {
        result = fresh;
      }
    }
    if (result.items.length === 0 && genre !== "" && page === 1) {
      const candidates = genreCandidates(genre);
      for (let index = 0; index < candidates.length; index++) {
        host.log("Hanime1 分类 " + label + " 无内容，改用相近分类 " + candidates[index]);
        const candidate = { genre: candidates[index] };
        const attempt = parseListing(page, searchAddress(candidate, page), candidate, false);
        if (attempt.items.length > 0) {
          result = attempt;
          usedParams = candidate;
          break;
        }
      }
    }
    if (result.items.length === 0 && genre !== "" && page === 1) {
      const href = genreHref(genre);
      const address = href ? withPage(href, page) : "";
      if (address && address !== primary) {
        host.log("Hanime1 分类 " + label + " 无内容，改用站点链接重试");
        const retry = parseListing(page, address, params, false);
        if (retry.items.length > 0) {
          result = retry;
        }
      }
    }
    let contextItems = [];
    const hasEpisodes = result.items.some((item) => parseTitle(item.title).episode > 0);
    if (hasEpisodes) {
      try {
        contextItems = parseListing(page + 1, searchAddress(usedParams, page + 1), usedParams, false).items;
      } catch (error) {
        contextItems = [];
      }
    }
    result.items = groupSeries(result.items, contextItems);
    if (result.items.length === 0) {
      result.warning = "Hanime1 分类「" + (genre || "全部") + "」取到 0 条";
    }
    return result;
  } catch (error) {
    host.log("Hanime1 分类 " + label + " 失败：" + clean(error && error.message ? error.message : error));
    throw error;
  }
}
function search(page, query) {
  const keyword = clean(query);
  if (!keyword) {
    return { items: [], hasMore: false };
  }
  if (keyword.length > 200 || /[\x00-\x1f\x7f]/.test(keyword)) {
    throw new Error("Hanime1 搜索词无效");
  }
  return listing(page, { query: keyword });
}

function detailPage(id) {
  const root = loadPage(watchUrl(id), true);
  const metadata = {};
  for (const node of select(root, (entry) => entry.tag === "meta")) {
    const key = attr(node, "property") || attr(node, "name");
    if (key.startsWith("og:")) {
      metadata[key] = attr(node, "content");
    }
  }
  if (videoId(metadata["og:url"]) !== id) {
    throw new Error("Hanime1 详情与请求的视频 ID 不一致");
  }
  const player = select(root, (node) => node.tag === "video" && attr(node, "id") === "player")[0];
  const titleNode = select(root, (node) => attr(node, "id") === "shareBtn-title")[0];
  const title = clean(text(titleNode)) || clean(metadata["og:title"]);
  if (!player || !title) {
    throw new Error("Hanime1 详情缺少播放器或标题，请在站点确认访问权限");
  }
  return { root, player, metadata, title };
}

function playlistItems(root) {
  const items = [];
  const seen = new Set();
  for (const card of select(root, (node) => hasClass(node, "playlist-video-card"))) {
    const anchor = select(card, (node) => node.tag === "a" && videoId(attr(node, "href")) !== "")[0];
    const id = videoId(attr(anchor, "href"));
    if (id === "" || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const titleNode = select(card, (node) => hasClass(node, "video-title"))[0];
    const image = select(card, (node) => node.tag === "img" && hasClass(node, "main-thumb"))[0];
    items.push({ id, title: clean(text(titleNode)), cover: coverUrl(attr(image, "src")) });
  }
  return items;
}

function detail(sourceId) {
  if (typeof sourceId === "string" && sourceId.indexOf("series:") === 0) {
    return seriesDetail(sourceId);
  }
  const page = detailPage(sourceId);
  const cover = coverUrl(page.metadata["og:image"]) || coverUrl(attr(page.player, "poster"));
  const description = clean(page.metadata["og:description"]);
  const groups = {};
  for (const item of playlistItems(page.root)) {
    const parsed = parseTitle(item.title);
    if (parsed.episode <= 0) {
      continue;
    }
    const key = normalizeTitle(parsed.base);
    if (key === "") {
      continue;
    }
    const group = groups[key] || (groups[key] = { base: parsed.base, episodes: {}, hasCurrent: false });
    if (!group.episodes[parsed.episode]) {
      group.episodes[parsed.episode] = item;
    }
    if (item.id === sourceId) {
      group.hasCurrent = true;
    }
  }
  let chosen = null;
  for (const key of Object.keys(groups)) {
    const group = groups[key];
    const episodes = Object.keys(group.episodes).map(Number).sort((left, right) => left - right);
    if (!group.hasCurrent || episodes.length < 2) {
      continue;
    }
    if (!chosen || episodes.length > chosen.episodes.length) {
      chosen = { base: group.base, episodes, items: group.episodes };
    }
  }
  if (chosen) {
    const chapters = chosen.episodes.map((episode) => {
      const item = chosen.items[episode];
      return {
        id: host.chapterId(sourceId, String(episode)),
        source: host.source,
        title: clean(item.title) || "第 " + episode + " 集",
        currentEpisode: episode,
        videoUrl: watchUrl(item.id),
        referer: siteBaseUrl + "/",
      };
    });
    const latest = chosen.episodes[chosen.episodes.length - 1];
    const result = drama(sourceId, chosen.base || page.title, cover, description);
    result.totalEpisode = latest;
    result.episodeCount = latest;
    return { drama: result, chapters };
  }
  return {
    drama: drama(sourceId, page.title, cover, description),
    chapters: [{
      id: host.chapterId(sourceId, "1"), source: host.source, title: "正片", currentEpisode: 1,
      videoUrl: watchUrl(sourceId), referer: siteBaseUrl + "/",
    }],
  };
}
function resolveMedia(task) {
  const chapter = task ? task.chapter : null;
  const id = chapter ? videoId(chapter.videoUrl) : "";
  if (!numericId(id)) {
    throw new Error("Hanime1 播放任务缺少有效的视频地址，请重新获取详情");
  }
  const page = detailPage(id);
  const seconds = Number(page.metadata["og:video:duration"]);
  const durationMs = Number.isFinite(seconds) && seconds > 0 && seconds <= 86400 ? Math.round(seconds * 1000) : 0;
  const variants = [];
  const seen = new Set();
  for (const source of select(page.player, (node) => node.tag === "source")) {
    const parsed = mediaUrl(attr(source, "src"));
    if (!parsed || attr(source, "type").toLowerCase() !== "video/mp4" || seen.has(parsed.href)) {
      continue;
    }
    const size = attr(source, "size");
    const quality = /^[1-9][0-9]{1,3}$/.test(size) ? Number(size) : 0;
    seen.add(parsed.href);
    variants.push({ url: parsed.href, referer: watchUrl(id), quality, durationMs });
  }
  if (variants.length === 0) {
    throw new Error("Hanime1 未返回支持的 MP4 地址，请确认访问权限或媒体地址是否变化");
  }
  variants.sort((left, right) => right.quality - left.quality);
  return Object.assign({}, variants[0], { variants });
}

module.exports = { validCategory, categories, catalogPage, search, detail, resolveMedia };
