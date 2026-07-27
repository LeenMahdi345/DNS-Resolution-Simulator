// =========================================================================
// DNS Resolution Simulator
// =========================================================================
// This file will be organized into clearly commented sections as features
// are added milestone by milestone. For now, it only wires up the tab
// navigation between the Resolver view and the Admin Panel view.
// =========================================================================


// ===== 1. SEED DATA =====

const ROOT_ZONE = {
  nameservers: [
    { host: "a.root-servers.net", ip: "198.41.0.4" },
    { host: "b.root-servers.net", ip: "192.228.79.201" }
  ]
};

const TLD_ZONES = {
  com: {
    nameservers: [
      { host: "a.gtld-servers.net", ip: "192.5.6.30" },
      { host: "b.gtld-servers.net", ip: "192.33.14.30" }
    ],
    delegations: {
      "example.com": {
        ns: [
          { type: "NS", value: "ns1.example.com", ttl: 172800 },
          { type: "NS", value: "ns2.example.com", ttl: 172800 }
        ],
        glue: [
          { type: "A", name: "ns1.example.com", value: "192.0.2.1", ttl: 172800 },
          { type: "A", name: "ns2.example.com", value: "192.0.2.2", ttl: 172800 }
        ]
      }
    }
  }
};

const AUTHORITATIVE_ZONES = {
  "example.com": {
    nameservers: [
      { host: "ns1.example.com", ip: "192.0.2.1" },
      { host: "ns2.example.com", ip: "192.0.2.2" }
    ],
    records: {
      "example.com": [
        { type: "NS", value: "ns1.example.com", ttl: 172800 },
        { type: "NS", value: "ns2.example.com", ttl: 172800 },
        { type: "A", value: "93.184.216.34", ttl: 3600 },
        { type: "MX", value: { priority: 10, host: "mail.example.com" }, ttl: 3600 },
        { type: "TXT", value: "v=spf1 include:_spf.example.com ~all", ttl: 3600 }
      ],
      "www.example.com": [
        { type: "CNAME", value: "example.com", ttl: 3600 }
      ],
      "mail.example.com": [
        { type: "A", value: "93.184.216.35", ttl: 3600 }
      ]
    }
  }
};

// ===== 2. ZONE DATABASE HELPERS =====

function findAuthoritativeZoneName(hostname) {
  const zoneNames = Object.keys(AUTHORITATIVE_ZONES);
  for (const zoneName of zoneNames) {
    if (hostname === zoneName || hostname.endsWith("." + zoneName)) {
      return zoneName;
    }
  }
  return null;
}

function findZoneRecords(zoneName) {
  const zone = AUTHORITATIVE_ZONES[zoneName];
  return zone ? zone.records : null;
}

function findRecord(hostname, type) {
  const zoneName = findAuthoritativeZoneName(hostname);
  if (!zoneName) {
    return [];
  }

  const records = findZoneRecords(zoneName);
  if (!records || !records[hostname]) {
    return [];
  }

  return records[hostname].filter(function (record) {
    return record.type === type;
  });
}

function getTld(name) {
  const labels = name.split(".");
  return labels[labels.length - 1];
}

function upsertRecord(zoneName, hostname, record) {
  const zone = AUTHORITATIVE_ZONES[zoneName];
  if (!zone) {
    return;
  }

  if (!zone.records[hostname]) {
    zone.records[hostname] = [];
  }

  const existingIndex = zone.records[hostname].findIndex(function (r) {
    return r.type === record.type;
  });

  if (existingIndex !== -1) {
    zone.records[hostname][existingIndex] = record;
  } else {
    zone.records[hostname].push(record);
  }
}

function deleteRecordFromZone(zoneName, hostname, type) {
  const zone = AUTHORITATIVE_ZONES[zoneName];
  if (!zone || !zone.records[hostname]) {
    return;
  }

  zone.records[hostname] = zone.records[hostname].filter(function (r) {
    return r.type !== type;
  });

  if (zone.records[hostname].length === 0) {
    delete zone.records[hostname];
  }
}

function addZone(zoneName, nsHost, nsIp) {
  if (AUTHORITATIVE_ZONES[zoneName]) {
    return false;
  }

  AUTHORITATIVE_ZONES[zoneName] = {
    nameservers: [{ host: nsHost, ip: nsIp }],
    records: {
      [zoneName]: [{ type: "NS", value: nsHost, ttl: 172800 }]
    }
  };

  const tld = getTld(zoneName);
  if (!TLD_ZONES[tld]) {
    TLD_ZONES[tld] = {
      nameservers: [{ host: "a." + tld + "-gtld-servers.net", ip: "192.0.2.100" }],
      delegations: {}
    };
  }

  TLD_ZONES[tld].delegations[zoneName] = {
    ns: [{ type: "NS", value: nsHost, ttl: 172800 }],
    glue: [{ type: "A", name: nsHost, value: nsIp, ttl: 172800 }]
  };

  return true;
}


// ===== 3. CACHE (TTL) =====

const dnsCache = new Map();
const CACHE_TICK_MS = 1000;

function getCacheKey(name, type) {
  return name.toLowerCase() + "|" + type;
}

function getFromCache(name, type) {
  const key = getCacheKey(name, type);
  const entry = dnsCache.get(key);

  if (!entry) {
    return null;
  }

  if (Date.now() >= entry.expiresAt) {
    dnsCache.delete(key);
    return null;
  }

  return entry.record;
}

function setCache(name, type, record) {
  const key = getCacheKey(name, type);
  dnsCache.set(key, {
    name: name.toLowerCase(),
    type: type,
    record: record,
    expiresAt: Date.now() + record.ttl * 1000
  });
}

function pruneExpiredCache() {
  const now = Date.now();
  dnsCache.forEach(function (entry, key) {
    if (now >= entry.expiresAt) {
      dnsCache.delete(key);
    }
  });
}

function invalidateCacheForName(hostname) {
  const prefix = hostname.toLowerCase() + "|";
  Array.from(dnsCache.keys()).forEach(function (key) {
    if (key.indexOf(prefix) === 0) {
      dnsCache.delete(key);
    }
  });
}


// ===== 4. RESOLVER =====

const MAX_CNAME_DEPTH = 10;

function resolveDomain(name, type) {
  const hops = [];
  const cnameChain = [];
  const visited = new Set();

  let currentName = name.trim().toLowerCase();
  let finalRecords = null;
  let error = null;

  for (let i = 0; i < MAX_CNAME_DEPTH; i++) {
    if (visited.has(currentName)) {
      error = "CNAME loop detected for " + currentName;
      break;
    }
    visited.add(currentName);

    // 1. Check cache first for the requested type
    const cachedAnswer = getFromCache(currentName, type);
    if (cachedAnswer) {
      hops.push({
        step: "cache",
        message: "Answer for " + currentName + " (" + type + ") found in cache."
      });
      finalRecords = [cachedAnswer];
      break;
    }

    // 2. Check cache for a CNAME at this name (CNAME takes priority over other types)
    if (type !== "CNAME") {
      const cachedCname = getFromCache(currentName, "CNAME");
      if (cachedCname) {
        hops.push({
          step: "cache",
          message: "CNAME for " + currentName + " found in cache -> " + cachedCname.value
        });
        cnameChain.push({ from: currentName, to: cachedCname.value });
        currentName = cachedCname.value;
        continue;
      }
    }

    // 3. Query root -> referral to TLD
    hops.push({
      step: "root",
      message: "Querying root servers for \"" + currentName + "\"..."
    });

    const tldName = getTld(currentName);
    const tldZone = TLD_ZONES[tldName];
    if (!tldZone) {
      error = "No TLD zone found for ." + tldName;
      break;
    }
    hops.push({
      step: "tld",
      message: "Root refers to ." + tldName + " TLD servers."
    });

    // 4. Query TLD -> referral to authoritative zone
    const zoneName = findAuthoritativeZoneName(currentName);
    const delegation = zoneName ? tldZone.delegations[zoneName] : null;
    if (!delegation) {
      error = "NXDOMAIN: no delegation found for " + currentName;
      break;
    }
    hops.push({
      step: "authoritative-referral",
      message: "TLD refers to authoritative servers for \"" + zoneName + "\"."
    });

    // 5. Query authoritative zone for the answer
    const cnameRecords = findRecord(currentName, "CNAME");
    if (cnameRecords.length > 0 && type !== "CNAME") {
      const cnameRecord = cnameRecords[0];
      hops.push({
        step: "answer",
        message: "\"" + currentName + "\" is a CNAME to \"" + cnameRecord.value + "\".",
        record: cnameRecord
      });
      setCache(currentName, "CNAME", cnameRecord);
      cnameChain.push({ from: currentName, to: cnameRecord.value });
      currentName = cnameRecord.value;
      continue;
    }

    const answerRecords = findRecord(currentName, type);
    if (answerRecords.length > 0) {
      hops.push({
        step: "answer",
        message: "Authoritative server for \"" + zoneName + "\" answers with " + type + " record(s).",
        record: answerRecords[0]
      });
      answerRecords.forEach(function (record) {
        setCache(currentName, type, record);
      });
      finalRecords = answerRecords;
      break;
    }

    error = "NXDOMAIN: no " + type + " record found for " + currentName;
    break;
  }

  if (!finalRecords && !error) {
    error = "Too many CNAME redirects (possible loop) starting at " + name;
  }

  return {
    queriedName: name,
    queriedType: type,
    hops: hops,
    cnameChain: cnameChain,
    finalRecords: finalRecords,
    error: finalRecords ? null : error
  };
}


// ===== 5. DIG TRACE FORMATTER =====

function formatRecordValue(record) {
  if (record.type === "MX") {
    return record.value.priority + " " + record.value.host;
  }
  return record.value;
}

function formatDigRecordLine(name, record) {
  return name + ".\t" + record.ttl + "\tIN\t" + record.type + "\t" + formatRecordValue(record);
}

function buildDigTrace(result) {
  const lines = [];
  lines.push("; <<>> DNS Trace Simulator <<>> " + result.queriedName + " " + result.queriedType);
  lines.push(";; global options: +cmd");
  lines.push("");

  result.hops.forEach(function (hop) {
    lines.push(";; " + hop.message);

    if (hop.step === "answer" && hop.record) {
      lines.push(formatDigRecordLine(result.queriedName, hop.record));
    }

    lines.push("");
  });

  if (result.finalRecords) {
    lines.push(";; ANSWER: " + result.finalRecords.length + " record(s) received");
  } else {
    lines.push(";; " + result.error);
  }

  return lines.join("\n");
}


// ===== 6. RENDERING / DOM =====

function renderHops(hops) {
  const list = document.getElementById("hops-list");
  list.innerHTML = "";

  if (hops.length === 0) {
    list.innerHTML = "<li class=\"placeholder\">No steps recorded.</li>";
    return;
  }

  hops.forEach(function (hop) {
    const li = document.createElement("li");
    li.textContent = hop.message;
    list.appendChild(li);
  });
}

function renderFinalAnswer(result) {
  const container = document.getElementById("final-answer");
  container.innerHTML = "";

  if (result.error) {
    const p = document.createElement("p");
    p.className = "error";
    p.textContent = result.error;
    container.appendChild(p);
    return;
  }

  if (result.cnameChain.length > 0) {
    const chainP = document.createElement("p");
    const chainNames = result.cnameChain.map(function (hop) {
      return hop.to;
    });
    chainP.textContent = "CNAME chain: " + result.queriedName + " -> " + chainNames.join(" -> ");
    container.appendChild(chainP);
  }

  result.finalRecords.forEach(function (record) {
    const p = document.createElement("p");
    p.textContent = record.type + " record: " + formatRecordValue(record) + " (TTL: " + record.ttl + "s)";
    container.appendChild(p);
  });
}

const TRACE_STEP_META = {
  root: { icon: "🌍", title: "Root Server" },
  tld: { icon: "📂", title: "TLD Server" },
  "authoritative-referral": { icon: "🏠", title: "Authoritative Server" },
  answer: { icon: "📄", title: "Server Response" },
  cache: { icon: "⚡", title: "Cache Hit" }
};

function buildTraceArrow() {
  const arrow = document.createElement("div");
  arrow.className = "trace-arrow";
  arrow.textContent = "↓";
  return arrow;
}

function buildTraceCard(hop) {
  const meta = TRACE_STEP_META[hop.step] || { icon: "🔹", title: "Step" };

  const card = document.createElement("div");
  card.className = "trace-card";

  const header = document.createElement("div");
  header.className = "trace-card-header";
  header.innerHTML =
    "<span class=\"trace-icon\">" + meta.icon + "</span>" +
    "<span class=\"trace-title\">" + meta.title + "</span>";
  card.appendChild(header);

  const message = document.createElement("p");
  message.className = "trace-message";
  message.textContent = hop.message;
  card.appendChild(message);

  if (hop.record) {
    const recordChip = document.createElement("div");
    recordChip.className = "trace-record-chip";
    recordChip.textContent =
      hop.record.type + "  " + formatRecordValue(hop.record) + "  (TTL " + hop.record.ttl + "s)";
    card.appendChild(recordChip);
  }

  return card;
}

function buildFinalAnswerCard(result) {
  const card = document.createElement("div");
  card.className = "trace-card trace-final-card";

  const header = document.createElement("div");
  header.className = "trace-card-header";
  header.innerHTML = "<span class=\"trace-icon\">✅</span><span class=\"trace-title\">Final Answer</span>";
  card.appendChild(header);

  result.finalRecords.forEach(function (record) {
    const row = document.createElement("div");
    row.className = "trace-final-row";
    row.innerHTML =
      "<span class=\"trace-final-type\">" + record.type + "</span>" +
      "<span class=\"trace-final-value\">" + formatRecordValue(record) + "</span>" +
      "<span class=\"trace-final-ttl\">TTL " + record.ttl + "s</span>";
    card.appendChild(row);
  });

  return card;
}

function buildErrorCard(errorMessage) {
  const card = document.createElement("div");
  card.className = "trace-card trace-error-card";

  const header = document.createElement("div");
  header.className = "trace-card-header";
  header.innerHTML = "<span class=\"trace-icon\">❌</span><span class=\"trace-title\">Resolution Failed</span>";
  card.appendChild(header);

  const message = document.createElement("p");
  message.className = "trace-message";
  message.textContent = errorMessage;
  card.appendChild(message);

  return card;
}

function renderTrace(result) {
  const container = document.getElementById("dig-trace");
  container.innerHTML = "";

  if (result.hops.length === 0) {
    container.innerHTML = "<p class=\"placeholder\">No trace yet. Perform a lookup to generate one.</p>";
    return;
  }

  result.hops.forEach(function (hop) {
    container.appendChild(buildTraceCard(hop));
    container.appendChild(buildTraceArrow());
  });

  if (result.finalRecords) {
    container.appendChild(buildFinalAnswerCard(result));
  } else if (result.error) {
    container.appendChild(buildErrorCard(result.error));
  }
}

function renderCacheTable() {
  const tbody = document.getElementById("cache-table-body");
  tbody.innerHTML = "";

  if (dnsCache.size === 0) {
    tbody.innerHTML = "<tr><td colspan=\"4\" class=\"placeholder\">Cache is empty.</td></tr>";
    return;
  }

  dnsCache.forEach(function (entry) {
    const remainingMs = entry.expiresAt - Date.now();
    const remainingSec = Math.max(0, Math.ceil(remainingMs / 1000));

    const row = document.createElement("tr");
    row.innerHTML =
      "<td>" + entry.name + "</td>" +
      "<td>" + entry.type + "</td>" +
      "<td>" + formatRecordValue(entry.record) + "</td>" +
      "<td>" + remainingSec + "s</td>";
    tbody.appendChild(row);
  });
}


// ===== 7. ADMIN PANEL LOGIC =====

function populateZoneSelect() {
  const select = document.getElementById("admin-zone-select");
  select.innerHTML = "";

  Object.keys(AUTHORITATIVE_ZONES).forEach(function (zoneName) {
    const option = document.createElement("option");
    option.value = zoneName;
    option.textContent = zoneName;
    select.appendChild(option);
  });
}

function renderValueFields(type) {
  const container = document.getElementById("admin-value-fields");

  if (type === "MX") {
    container.innerHTML =
      "<label>Priority <input type=\"number\" id=\"admin-value-priority\" value=\"10\" required></label>" +
      "<label>Mail host <input type=\"text\" id=\"admin-value-host\" placeholder=\"mail.example.com\" required></label>";
  } else if (type === "A") {
    container.innerHTML = "<label>IP address <input type=\"text\" id=\"admin-value-simple\" placeholder=\"93.184.216.34\" required></label>";
  } else if (type === "CNAME") {
    container.innerHTML = "<label>Target hostname <input type=\"text\" id=\"admin-value-simple\" placeholder=\"example.com\" required></label>";
  } else if (type === "NS") {
    container.innerHTML = "<label>Nameserver hostname <input type=\"text\" id=\"admin-value-simple\" placeholder=\"ns1.example.com\" required></label>";
  } else {
    container.innerHTML = "<label>Text value <input type=\"text\" id=\"admin-value-simple\" placeholder=\"v=spf1 ...\" required></label>";
  }
}

function getRecordValueFromForm(type) {
  if (type === "MX") {
    return {
      priority: Number(document.getElementById("admin-value-priority").value),
      host: document.getElementById("admin-value-host").value.trim()
    };
  }
  return document.getElementById("admin-value-simple").value.trim();
}

function renderAdminTable() {
  const tbody = document.getElementById("admin-table-body");
  tbody.innerHTML = "";

  const rows = [];
  Object.keys(AUTHORITATIVE_ZONES).forEach(function (zoneName) {
    const records = AUTHORITATIVE_ZONES[zoneName].records;
    Object.keys(records).forEach(function (hostname) {
      records[hostname].forEach(function (record) {
        rows.push({ zoneName: zoneName, hostname: hostname, record: record });
      });
    });
  });

  if (rows.length === 0) {
    tbody.innerHTML = "<tr><td colspan=\"6\" class=\"placeholder\">No records yet.</td></tr>";
    return;
  }

  rows.forEach(function (row) {
    const tr = document.createElement("tr");

    tr.innerHTML =
      "<td>" + row.zoneName + "</td>" +
      "<td>" + row.hostname + "</td>" +
      "<td>" + row.record.type + "</td>" +
      "<td>" + formatRecordValue(row.record) + "</td>" +
      "<td>" + row.record.ttl + "</td>";

    const actionTd = document.createElement("td");
    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.textContent = "Delete";
    deleteBtn.addEventListener("click", function () {
      deleteRecordFromZone(row.zoneName, row.hostname, row.record.type);
      invalidateCacheForName(row.hostname);
      saveToStorage();
      renderAdminTable();
      renderCacheTable();
    });
    actionTd.appendChild(deleteBtn);
    tr.appendChild(actionTd);

    tbody.appendChild(tr);
  });
}

function handleRecordFormSubmit(event) {
  event.preventDefault();

  const zoneName = document.getElementById("admin-zone-select").value;
  const hostname = document.getElementById("admin-hostname").value.trim().toLowerCase();
  const type = document.getElementById("admin-type-select").value;
  const ttl = Number(document.getElementById("admin-ttl").value);
  const value = getRecordValueFromForm(type);

  if (!zoneName || !hostname) {
    return;
  }

  upsertRecord(zoneName, hostname, { type: type, value: value, ttl: ttl });
  invalidateCacheForName(hostname);
  saveToStorage();
  renderAdminTable();
  renderCacheTable();

  event.target.reset();
  renderValueFields(document.getElementById("admin-type-select").value);
}

function handleZoneFormSubmit(event) {
  event.preventDefault();

  const zoneName = document.getElementById("new-zone-name").value.trim().toLowerCase();
  const nsHost = document.getElementById("new-zone-ns-host").value.trim().toLowerCase();
  const nsIp = document.getElementById("new-zone-ns-ip").value.trim();

  const added = addZone(zoneName, nsHost, nsIp);
  if (!added) {
    alert("Zone already exists.");
    return;
  }

  saveToStorage();
  populateZoneSelect();
  renderAdminTable();
  event.target.reset();
}


// ===== 8. PERSISTENCE =====

const STORAGE_KEY = "dnsSimulatorData";

function saveToStorage() {
  const data = {
    tld: TLD_ZONES,
    authoritative: AUTHORITATIVE_ZONES
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

function loadFromStorage() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) {
    return;
  }

  const data = JSON.parse(raw);

  Object.keys(TLD_ZONES).forEach(function (key) {
    delete TLD_ZONES[key];
  });
  Object.assign(TLD_ZONES, data.tld);

  Object.keys(AUTHORITATIVE_ZONES).forEach(function (key) {
    delete AUTHORITATIVE_ZONES[key];
  });
  Object.assign(AUTHORITATIVE_ZONES, data.authoritative);
}


// ===== 9. EVENT WIRING / INIT =====

function initTabs() {
  const tabButtons = document.querySelectorAll(".tab-btn");

  tabButtons.forEach(function (button) {
    button.addEventListener("click", function () {
      const targetTab = button.getAttribute("data-tab");

      tabButtons.forEach(function (btn) {
        btn.classList.remove("active");
      });

      button.classList.add("active");

      document.querySelectorAll(".view").forEach(function (view) {
        view.classList.remove("active");
      });

      document
        .getElementById("view-" + targetTab)
        .classList.add("active");
    });
  });
}

function handleLookupFormSubmit(event) {
  event.preventDefault();

  const domain = document.getElementById("domain-input").value.trim().toLowerCase();
  const type = document.getElementById("type-input").value;

  const result = resolveDomain(domain, type);

  renderHops(result.hops);
  renderFinalAnswer(result);
  renderTrace(result);
  renderCacheTable();
}

function initLookupForm() {
  document.getElementById("lookup-form").addEventListener("submit", handleLookupFormSubmit);
}

function initAdminForms() {
  document.getElementById("record-form").addEventListener("submit", handleRecordFormSubmit);
  document.getElementById("zone-form").addEventListener("submit", handleZoneFormSubmit);

  document.getElementById("admin-type-select").addEventListener("change", function (event) {
    renderValueFields(event.target.value);
  });
}

function initCacheCountdown() {
  setInterval(function () {
    pruneExpiredCache();
    renderCacheTable();
  }, CACHE_TICK_MS);
}

document.addEventListener("DOMContentLoaded", function () {
  loadFromStorage();

  initTabs();
  initLookupForm();
  initAdminForms();
  initCacheCountdown();

  populateZoneSelect();
  renderValueFields(document.getElementById("admin-type-select").value);
  renderAdminTable();
  renderCacheTable();
});
