package ca.erplibre.home.media;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

/**
 * The page the computer's browser opens: one HTML document, its script and
 * its style, served from memory. Nothing inline (the CSP allows the page's
 * own /drop.js and /drop.css only) and nothing external, so the page works
 * on a Wi-Fi without Internet and loads no third-party code.
 *
 * The HTML names its language (« fr » or « en », the app's) and holds no
 * text: the script fills every element marked data-t from FR or EN. It
 * shows text with textContent only, never as markup, so a file name cannot
 * inject anything.
 *
 * The script logs in with the code, keeps the session token in the tab's
 * sessionStorage (gone with the tab, never sent by the browser on its own,
 * unlike a cookie), then sends the files one PUT at a time from a queue,
 * with each file's percentage and an abort for the current one. Before each
 * PUT it refuses, without sending it, a file whose extension is not one
 * the login answered (EXTENSIONS before a login: music and video), or
 * whose size passes the limits the login answered or the free space less
 * RESERVE; the server checks the same again. The login's kind, « media » or
 * « photos », sets the album's label, the file picker's types and the
 * choice text, so the page says which album receives and what it accepts.
 *
 * Only a 401 ends the session in the page. A state poll or a login that
 * gets no answer (the computer's Wi-Fi dropping for a moment) keeps the
 * token and the form and says the connection is lost; the poll tries again
 * every 5 s. The queue is a polite live region that says each file's state
 * once per change: the percentage beside it is aria-hidden, and the
 * progress bar is named after its file.
 */
final class DropPage {

    /** The extensions MediaKinds reads as audio or video: the script and the server accept the same. */
    static final String[] EXTENSIONS = MediaKinds.mediaExtensions();

    static final Map<String, String> FR;
    static final Map<String, String> EN;

    static {
        Map<String, String> fr = new LinkedHashMap<>();
        Map<String, String> en = new LinkedHashMap<>();
        both(fr, en, "title", "Envoyer vers le téléphone", "Send to the phone");
        both(fr, en, "fingerprint",
                "Le navigateur avertit d'un certificat inconnu : le téléphone en fait un nouveau à chaque "
                        + "ouverture de la page. Comparez l'empreinte affichée sur le téléphone avant de continuer.",
                "The browser warns about an unknown certificate: the phone makes a new one each time the page "
                        + "opens. Compare the fingerprint shown on the phone before you continue.");
        both(fr, en, "code_label", "Code à 6 chiffres affiché sur le téléphone", "6-digit code shown on the phone");
        both(fr, en, "unlock", "Ouvrir", "Open");
        both(fr, en, "code_format", "Le code compte 6 chiffres.", "The code has 6 digits.");
        both(fr, en, "wrong_code", "Code erroné. Essais restants : {n}", "Wrong code. Attempts left: {n}");
        both(fr, en, "locked", "Trop de codes erronés : la page est fermée.", "Too many wrong codes: the page is closed.");
        both(fr, en, "busy_login", "Un autre navigateur utilise déjà cette page.",
                "Another browser is already using this page.");
        both(fr, en, "no_answer", "Le téléphone ne répond pas. Vérifiez le Wi-Fi, puis réessayez.",
                "The phone does not answer. Check the Wi-Fi, then try again.");
        both(fr, en, "lost",
                "Connexion au téléphone perdue : nouvel essai toutes les 5 secondes. "
                        + "Si la page a été fermée sur le téléphone, rouvrez-la.",
                "Connection to the phone lost: trying again every 5 seconds. "
                        + "If the page was closed on the phone, open it again.");
        both(fr, en, "album", "Album :", "Album:");
        both(fr, en, "album_photos", "Album photo du téléphone :", "Phone photo album:");
        both(fr, en, "limits", "Au plus {file} par fichier, {batch} et {files} fichiers en tout.",
                "At most {file} per file, {batch} and {files} files in all.");
        both(fr, en, "free", "Libre sur le téléphone : {free}", "Free on the phone: {free}");
        both(fr, en, "free_unknown", "Libre sur le téléphone : inconnu", "Free on the phone: unknown");
        both(fr, en, "sent", "Envoyés : {files} fichiers, {bytes}", "Sent: {files} files, {bytes}");
        both(fr, en, "closes_in", "Sans envoi, la page se ferme dans {min} min.",
                "Without an upload, the page closes in {min} min.");
        both(fr, en, "choose", "Choisir des fichiers audio ou vidéo, ou les déposer ici",
                "Choose audio or video files, or drop them here");
        both(fr, en, "choose_photos", "Choisir des photos (JPEG, PNG, WebP, HEIC, GIF), ou les déposer ici",
                "Choose photos (JPEG, PNG, WebP, HEIC, GIF), or drop them here");
        both(fr, en, "cancel_one", "Annuler", "Cancel");
        both(fr, en, "cancel_all", "Tout annuler", "Cancel all");
        both(fr, en, "finish", "Terminer", "Finish");
        both(fr, en, "closed", "La page est fermée. Rouvrez-la depuis le téléphone pour envoyer d'autres fichiers.",
                "The page is closed. Open it again from the phone to send more files.");
        both(fr, en, "state_waiting", "En attente", "Waiting");
        both(fr, en, "state_sending", "Envoi en cours", "Sending");
        both(fr, en, "pct", "{pct} %", "{pct}%");
        both(fr, en, "state_saved", "Enregistré : {name}", "Saved: {name}");
        both(fr, en, "reason_not_media", "Refusé : ce n'est pas un fichier audio ou vidéo.",
                "Refused: not an audio or video file.");
        both(fr, en, "reason_not_image", "Refusé : ce n'est pas une photo JPEG, PNG, WebP, HEIC ou GIF.",
                "Refused: not a JPEG, PNG, WebP, HEIC or GIF photo.");
        both(fr, en, "reason_type_mismatch", "Refusé : l'extension ne correspond pas au contenu.",
                "Refused: the extension does not match the content.");
        both(fr, en, "reason_name_taken", "Refusé : ce nom est déjà pris trop de fois.",
                "Refused: this name is taken too many times.");
        both(fr, en, "reason_too_large", "Refusé : fichier trop gros (au plus 4 Gio).",
                "Refused: file too large (4 GiB at most).");
        both(fr, en, "reason_batch_full", "Refusé : limite de cette ouverture atteinte.",
                "Refused: the limit of this opening is reached.");
        both(fr, en, "reason_no_space", "Refusé : pas assez d'espace libre sur le téléphone.",
                "Refused: not enough free space on the phone.");
        both(fr, en, "reason_write_failed", "Échec : le téléphone n'a pas pu écrire le fichier.",
                "Failed: the phone could not write the file.");
        both(fr, en, "reason_unreadable", "Échec : envoi illisible.", "Failed: the upload could not be read.");
        both(fr, en, "reason_name_invalid", "Refusé : nom de fichier invalide.", "Refused: invalid file name.");
        both(fr, en, "reason_cut", "Interrompu : la connexion a été coupée.", "Interrupted: the connection was cut.");
        both(fr, en, "reason_cancelled", "Annulé", "Cancelled");
        both(fr, en, "reason_busy", "Refusé : un autre envoi est en cours.", "Refused: another upload is running.");
        both(fr, en, "units", "o Ko Mo Go To", "B KB MB GB TB");
        both(fr, en, "decimal", ",", ".");
        FR = Collections.unmodifiableMap(fr);
        EN = Collections.unmodifiableMap(en);
    }

    private static void both(Map<String, String> fr, Map<String, String> en, String key, String f, String e) {
        fr.put(key, f);
        en.put(key, e);
    }

    private DropPage() {}

    /** « en » for an English app, else « fr », the app's default; nothing else reaches the markup. */
    static String lang(String appLang) {
        return appLang != null && appLang.toLowerCase(Locale.ROOT).startsWith("en") ? "en" : "fr";
    }

    static String html(String appLang) {
        return "<!DOCTYPE html>\n"
                + "<html lang=\"" + lang(appLang) + "\">\n"
                + "<head>\n"
                + "<meta charset=\"utf-8\">\n"
                + "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n"
                + "<meta name=\"referrer\" content=\"no-referrer\">\n"
                + "<title>ERPLibre</title>\n"
                + "<link rel=\"icon\" href=\"data:,\">\n"
                + "<link rel=\"stylesheet\" href=\"/drop.css\">\n"
                + "</head>\n"
                + "<body>\n"
                + "<main>\n"
                + "<h1 data-t=\"title\"></h1>\n"
                + "<p class=\"warn\" data-t=\"fingerprint\"></p>\n"
                + "<section id=\"login\">\n"
                + "<form id=\"login-form\" novalidate>\n"
                + "<label for=\"code\" data-t=\"code_label\"></label>\n"
                + "<input id=\"code\" name=\"code\" inputmode=\"numeric\" autocomplete=\"one-time-code\" "
                + "maxlength=\"6\" pattern=\"[0-9]{6}\" required>\n"
                + "<button type=\"submit\" data-t=\"unlock\"></button>\n"
                + "</form>\n"
                + "<p id=\"login-msg\" class=\"msg\" role=\"alert\"></p>\n"
                + "</section>\n"
                + "<section id=\"drop\" hidden>\n"
                + "<p><span id=\"album-label\" data-t=\"album\"></span> <strong id=\"album\"></strong></p>\n"
                + "<p id=\"limits\"></p>\n"
                + "<p id=\"free\"></p>\n"
                + "<p id=\"sent\"></p>\n"
                + "<p id=\"closes\"></p>\n"
                + "<p id=\"lost\" class=\"msg\" role=\"status\"></p>\n"
                + "<label id=\"zone\" class=\"zone\"><span id=\"choose\" data-t=\"choose\"></span>"
                + "<input id=\"files\" type=\"file\" multiple accept=\"audio/*,video/*\"></label>\n"
                + "<ul id=\"queue\" aria-live=\"polite\"></ul>\n"
                + "<div class=\"actions\">\n"
                + "<button type=\"button\" id=\"cancel-one\" data-t=\"cancel_one\" disabled></button>\n"
                + "<button type=\"button\" id=\"cancel-all\" data-t=\"cancel_all\" disabled></button>\n"
                + "<button type=\"button\" id=\"finish\" data-t=\"finish\"></button>\n"
                + "</div>\n"
                + "</section>\n"
                + "<p id=\"closed\" class=\"msg\" role=\"alert\" hidden></p>\n"
                + "</main>\n"
                + "<script src=\"/drop.js\"></script>\n"
                + "</body>\n"
                + "</html>\n";
    }

    static final String JS = "(function () {\n"
            + "  \"use strict\";\n"
            + "  var T = " + dictionaries() + ";\n"
            + "  var EXT = " + extensions() + ";\n"
            + "  var RESERVE = " + ImportLimits.RESERVE_BYTES + ";\n"
            + "  var MAX_FILES = " + ImportLimits.MAX_FILES + ";\n"
            + "  var KEY = \"erplibre-drop\";\n"
            + "  var lang = document.documentElement.lang === \"en\" ? \"en\" : \"fr\";\n"
            + "  var token = null, info = null, current = null, closed = false, polling = false;\n"
            + "  var queue = [], sent = 0, files = 0, free = null;\n"
            + "\n"
            + "  function tr(key, args) {\n"
            + "    var s = T[lang][key] || key;\n"
            + "    if (args) Object.keys(args).forEach(function (k) { s = s.split(\"{\" + k + \"}\").join(String(args[k])); });\n"
            + "    return s;\n"
            + "  }\n"
            + "  function $(id) { return document.getElementById(id); }\n"
            + "  function size(n) {\n"
            + "    var units = tr(\"units\").split(\" \"), i = 0;\n"
            + "    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }\n"
            + "    var text = i === 0 ? String(n) : n.toFixed(n < 10 ? 1 : 0);\n"
            + "    return text.replace(\".\", tr(\"decimal\")) + \"\\u00a0\" + units[i];\n"
            + "  }\n"
            + "  function show(el, text) { el.textContent = text; }\n"
            + "\n"
            + "  Array.prototype.forEach.call(document.querySelectorAll(\"[data-t]\"), function (el) {\n"
            + "    show(el, tr(el.getAttribute(\"data-t\")));\n"
            + "  });\n"
            + "\n"
            + "  function api(method, path, body, done) {\n"
            + "    var xhr = new XMLHttpRequest();\n"
            + "    xhr.open(method, path);\n"
            + "    if (token) xhr.setRequestHeader(\"Authorization\", \"Bearer \" + token);\n"
            + "    if (body !== null) xhr.setRequestHeader(\"Content-Type\", \"application/json\");\n"
            + "    xhr.onload = function () {\n"
            + "      var json = null;\n"
            + "      try { json = JSON.parse(xhr.responseText); } catch (e) { json = null; }\n"
            + "      done(xhr.status, json || {});\n"
            + "    };\n"
            + "    xhr.onerror = function () { done(0, {}); };\n"
            + "    xhr.send(body === null ? null : JSON.stringify(body));\n"
            + "  }\n"
            + "\n"
            + "  function closePage() {\n"
            + "    closed = true;\n"
            + "    queue.forEach(function (item) { mark(item, \"reason_cancelled\"); });\n"
            + "    queue = [];\n"
            + "    if (current) current.xhr.abort();\n"
            + "    try { sessionStorage.removeItem(KEY); } catch (e) { /* storage off */ }\n"
            + "    $(\"login\").hidden = true;\n"
            + "    $(\"drop\").hidden = true;\n"
            + "    $(\"closed\").hidden = false;\n"
            + "    show($(\"closed\"), tr(\"closed\"));\n"
            + "  }\n"
            + "\n"
            + "  function showState(s) {\n"
            + "    if (typeof s.freeBytes !== \"undefined\") free = s.freeBytes;\n"
            + "    if (typeof s.receivedBytes === \"number\") sent = s.receivedBytes;\n"
            + "    if (typeof s.files === \"number\") files = s.files;\n"
            + "    show($(\"free\"), free === null ? tr(\"free_unknown\") : tr(\"free\", {free: size(free)}));\n"
            + "    show($(\"sent\"), tr(\"sent\", {files: files, bytes: size(sent)}));\n"
            + "    if (typeof s.closesInMs === \"number\") {\n"
            + "      show($(\"closes\"), tr(\"closes_in\", {min: Math.max(1, Math.ceil(s.closesInMs / 60000))}));\n"
            + "    }\n"
            + "  }\n"
            + "\n"
            + "  function showDrop() {\n"
            + "    $(\"login\").hidden = true;\n"
            + "    $(\"drop\").hidden = false;\n"
            + "    var photos = info.kind === \"photos\";\n"
            + "    show($(\"album-label\"), tr(photos ? \"album_photos\" : \"album\"));\n"
            + "    show($(\"choose\"), tr(photos ? \"choose_photos\" : \"choose\"));\n"
            + "    $(\"files\").accept = photos ? \"image/*,.heic,.heif\" : \"audio/*,video/*\";\n"
            + "    show($(\"album\"), info.album);\n"
            + "    show($(\"limits\"), tr(\"limits\", {file: size(info.maxFileBytes), batch: size(info.maxBatchBytes),\n"
            + "      files: MAX_FILES}));\n"
            + "    showState(info);\n"
            + "    refresh();\n"
            + "    setInterval(refresh, 5000);\n"
            + "  }\n"
            + "\n"
            + "  function refresh() {\n"
            + "    if (polling || closed) return;\n"
            + "    polling = true;\n"
            + "    api(\"GET\", \"/api/state\", null, function (status, json) {\n"
            + "      polling = false;\n"
            + "      if (status === 200) { lost(false); showState(json); }\n"
            + "      else if (status === 401) { if (!current) closePage(); }\n"
            + "      else lost(true);\n"
            + "    });\n"
            + "  }\n"
            + "\n"
            + "  function lost(on) {\n"
            + "    var text = on ? tr(\"lost\") : \"\";\n"
            + "    if ($(\"lost\").textContent !== text) show($(\"lost\"), text);\n"
            + "  }\n"
            + "\n"
            + "  $(\"login-form\").addEventListener(\"submit\", function (e) {\n"
            + "    e.preventDefault();\n"
            + "    var code = $(\"code\").value.replace(/\\s+/g, \"\");\n"
            + "    var msg = $(\"login-msg\");\n"
            + "    if (!/^[0-9]{6}$/.test(code)) { show(msg, tr(\"code_format\")); return; }\n"
            + "    api(\"POST\", \"/api/login\", {code: code}, function (status, json) {\n"
            + "      if (status === 200) {\n"
            + "        token = json.token;\n"
            + "        info = {album: json.album, kind: json.kind, extensions: json.extensions,\n"
            + "          maxFileBytes: json.maxFileBytes, maxBatchBytes: json.maxBatchBytes, freeBytes: json.freeBytes};\n"
            + "        try { sessionStorage.setItem(KEY, JSON.stringify({token: token, info: info})); } catch (x) { /* storage off */ }\n"
            + "        show(msg, \"\");\n"
            + "        showDrop();\n"
            + "      } else if (status === 401) {\n"
            + "        show(msg, tr(\"wrong_code\", {n: json.left}));\n"
            + "        $(\"code\").value = \"\";\n"
            + "      } else if (status === 409) {\n"
            + "        show(msg, tr(\"busy_login\"));\n"
            + "      } else if (status === 429) {\n"
            + "        show(msg, tr(\"locked\"));\n"
            + "        closePage();\n"
            + "      } else {\n"
            + "        show(msg, tr(\"no_answer\"));\n"
            + "      }\n"
            + "    });\n"
            + "  });\n"
            + "\n"
            + "  function takenOrBare(name) {\n"
            + "    var dot = name.lastIndexOf(\".\");\n"
            + "    if (dot <= 0) return true;\n"
            + "    var ext = name.slice(dot + 1);\n"
            + "    if (!/^[A-Za-z0-9]{1,16}$/.test(ext) || !/[A-Za-z]/.test(ext)) return true;\n"
            + "    var taken = info.extensions && info.extensions.length ? info.extensions : EXT;\n"
            + "    return taken.indexOf(ext.toLowerCase()) >= 0;\n"
            + "  }\n"
            + "\n"
            + "  function check(file) {\n"
            + "    if (!takenOrBare(file.name)) return info.kind === \"photos\" ? \"not_image\" : \"not_media\";\n"
            + "    if (file.size > info.maxFileBytes) return \"too_large\";\n"
            + "    if (files >= MAX_FILES || sent + file.size > info.maxBatchBytes) return \"batch_full\";\n"
            + "    if (free !== null && file.size > free - RESERVE) return \"no_space\";\n"
            + "    return null;\n"
            + "  }\n"
            + "\n"
            + "  function mark(item, key, args) {\n"
            + "    show(item.state, tr(key, args));\n"
            + "    item.bar.hidden = item.pct.hidden = key !== \"state_sending\";\n"
            + "  }\n"
            + "\n"
            + "  function buttons() {\n"
            + "    $(\"cancel-one\").disabled = !current;\n"
            + "    $(\"cancel-all\").disabled = !current && queue.length === 0;\n"
            + "  }\n"
            + "\n"
            + "  function add(list) {\n"
            + "    Array.prototype.forEach.call(list, function (file) {\n"
            + "      var li = document.createElement(\"li\");\n"
            + "      var name = document.createElement(\"span\");\n"
            + "      name.className = \"name\";\n"
            + "      show(name, file.name + \" (\" + size(file.size) + \")\");\n"
            + "      var state = document.createElement(\"span\");\n"
            + "      state.className = \"state\";\n"
            + "      var pct = document.createElement(\"span\");\n"
            + "      pct.className = \"pct\";\n"
            + "      pct.setAttribute(\"aria-hidden\", \"true\");\n"
            + "      var bar = document.createElement(\"progress\");\n"
            + "      bar.max = 100;\n"
            + "      bar.value = 0;\n"
            + "      bar.setAttribute(\"aria-label\", file.name);\n"
            + "      li.appendChild(name);\n"
            + "      li.appendChild(state);\n"
            + "      li.appendChild(pct);\n"
            + "      li.appendChild(bar);\n"
            + "      $(\"queue\").appendChild(li);\n"
            + "      var item = {file: file, state: state, pct: pct, bar: bar};\n"
            + "      mark(item, \"state_waiting\");\n"
            + "      queue.push(item);\n"
            + "    });\n"
            + "    next();\n"
            + "  }\n"
            + "\n"
            + "  function next() {\n"
            + "    buttons();\n"
            + "    if (current || closed) return;\n"
            + "    var item = queue.shift();\n"
            + "    if (!item) return;\n"
            + "    var refused = check(item.file);\n"
            + "    if (refused) { mark(item, \"reason_\" + refused); next(); return; }\n"
            + "    var xhr = new XMLHttpRequest();\n"
            + "    current = {item: item, xhr: xhr};\n"
            + "    xhr.open(\"PUT\", \"/api/files/\" + encodeURIComponent(item.file.name));\n"
            + "    xhr.setRequestHeader(\"Authorization\", \"Bearer \" + token);\n"
            + "    xhr.upload.onprogress = function (e) {\n"
            + "      if (!e.lengthComputable || e.total === 0) return;\n"
            + "      var pct = Math.floor(e.loaded * 100 / e.total);\n"
            + "      if (pct === item.bar.value) return;\n"
            + "      item.bar.value = pct;\n"
            + "      show(item.pct, tr(\"pct\", {pct: pct}));\n"
            + "    };\n"
            + "    xhr.onload = function () {\n"
            + "      var json = {};\n"
            + "      try { json = JSON.parse(xhr.responseText) || {}; } catch (e) { json = {}; }\n"
            + "      if (xhr.status === 201) {\n"
            + "        sent += json.size;\n"
            + "        files += 1;\n"
            + "        if (free !== null) free -= json.size;\n"
            + "        mark(item, \"state_saved\", {name: json.name});\n"
            + "      } else if (xhr.status === 401) {\n"
            + "        mark(item, \"reason_cancelled\");\n"
            + "        done();\n"
            + "        closePage();\n"
            + "        return;\n"
            + "      } else {\n"
            + "        mark(item, T[lang][\"reason_\" + json.error] ? \"reason_\" + json.error : \"reason_write_failed\");\n"
            + "      }\n"
            + "      done();\n"
            + "    };\n"
            + "    xhr.onerror = function () { mark(item, \"reason_cut\"); done(); };\n"
            + "    xhr.onabort = function () { mark(item, \"reason_cancelled\"); done(); };\n"
            + "    buttons();\n"
            + "    show(item.pct, tr(\"pct\", {pct: 0}));\n"
            + "    mark(item, \"state_sending\");\n"
            + "    xhr.send(item.file);\n"
            + "  }\n"
            + "\n"
            + "  function done() {\n"
            + "    current = null;\n"
            + "    showState({});\n"
            + "    refresh();\n"
            + "    next();\n"
            + "  }\n"
            + "\n"
            + "  $(\"files\").addEventListener(\"change\", function () {\n"
            + "    add(this.files);\n"
            + "    this.value = \"\";\n"
            + "  });\n"
            + "  var zone = $(\"zone\");\n"
            + "  zone.addEventListener(\"dragover\", function (e) { e.preventDefault(); zone.classList.add(\"over\"); });\n"
            + "  zone.addEventListener(\"dragleave\", function () { zone.classList.remove(\"over\"); });\n"
            + "  zone.addEventListener(\"drop\", function (e) {\n"
            + "    e.preventDefault();\n"
            + "    zone.classList.remove(\"over\");\n"
            + "    if (!closed && e.dataTransfer) add(e.dataTransfer.files);\n"
            + "  });\n"
            + "  $(\"cancel-one\").addEventListener(\"click\", function () { if (current) current.xhr.abort(); });\n"
            + "  $(\"cancel-all\").addEventListener(\"click\", function () {\n"
            + "    queue.forEach(function (item) { mark(item, \"reason_cancelled\"); });\n"
            + "    queue = [];\n"
            + "    if (current) current.xhr.abort();\n"
            + "    buttons();\n"
            + "  });\n"
            + "  $(\"finish\").addEventListener(\"click\", function () {\n"
            + "    queue = [];\n"
            + "    if (current) current.xhr.abort();\n"
            + "    api(\"POST\", \"/api/close\", {}, function () { closePage(); });\n"
            + "  });\n"
            + "\n"
            + "  var kept = null;\n"
            + "  try { kept = JSON.parse(sessionStorage.getItem(KEY) || \"null\"); } catch (e) { kept = null; }\n"
            + "  if (kept && kept.token && kept.info) {\n"
            + "    token = kept.token;\n"
            + "    api(\"GET\", \"/api/state\", null, function (status, json) {\n"
            + "      if (status === 200) {\n"
            + "        info = kept.info;\n"
            + "        info.freeBytes = json.freeBytes;\n"
            + "        showDrop();\n"
            + "        showState(json);\n"
            + "      } else if (status === 401) {\n"
            + "        token = null;\n"
            + "        try { sessionStorage.removeItem(KEY); } catch (x) { /* storage off */ }\n"
            + "      } else {\n"
            + "        info = kept.info;\n"
            + "        showDrop();\n"
            + "      }\n"
            + "    });\n"
            + "  }\n"
            + "})();\n";

    static final String CSS = ":root { color-scheme: light dark; --accent: #2e7d32; }\n"
            + "body { margin: 0; font: 16px/1.5 system-ui, sans-serif; }\n"
            + "main { max-width: 42rem; margin: 0 auto; padding: 1.5rem 1rem; }\n"
            + "h1 { font-size: 1.5rem; margin: 0 0 1rem; }\n"
            + ".warn { border-left: 4px solid #e65100; padding: .5rem .75rem; background: rgba(230, 81, 0, .1); }\n"
            + "label { display: block; margin: 1rem 0 .25rem; }\n"
            + "input#code { font-size: 1.5rem; letter-spacing: .3em; width: 9em; padding: .4rem; }\n"
            + "button { min-height: 48px; min-width: 48px; padding: 0 1rem; margin: .5rem .5rem 0 0; font: inherit;"
            + " border-radius: 6px; border: 1px solid currentColor; cursor: pointer; }\n"
            + "button[type=submit], #finish { background: var(--accent); color: #fff; border-color: var(--accent); }\n"
            + "button:disabled { opacity: .5; cursor: default; }\n"
            + ".zone { border: 2px dashed currentColor; border-radius: 8px; padding: 2rem 1rem; text-align: center;"
            + " cursor: pointer; }\n"
            + ".zone.over { border-color: var(--accent); background: rgba(46, 125, 50, .1); }\n"
            + ".zone input { display: block; margin: 1rem auto 0; }\n"
            + "#queue { list-style: none; padding: 0; }\n"
            + "#queue li { padding: .5rem 0; border-bottom: 1px solid rgba(127, 127, 127, .3); }\n"
            + "#queue .name { display: block; overflow-wrap: anywhere; }\n"
            + "#queue .state, #queue .pct { font-size: .9rem; opacity: .8; }\n"
            + "#queue .pct { margin-left: .5rem; }\n"
            + "#queue progress { width: 100%; }\n"
            + ".msg { font-weight: bold; }\n"
            + "[hidden] { display: none !important; }\n";

    /** {"fr":{…},"en":{…}} as a JavaScript literal. */
    private static String dictionaries() {
        return "{\"fr\":" + object(FR) + ",\"en\":" + object(EN) + "}";
    }

    private static String object(Map<String, String> m) {
        StringBuilder b = new StringBuilder("{");
        for (Map.Entry<String, String> e : m.entrySet()) {
            if (b.length() > 1) b.append(',');
            b.append(jsString(e.getKey())).append(':').append(jsString(e.getValue()));
        }
        return b.append('}').toString();
    }

    private static String extensions() {
        StringBuilder b = new StringBuilder("[");
        for (String e : EXTENSIONS) {
            if (b.length() > 1) b.append(", ");
            b.append(jsString(e));
        }
        return b.append(']').toString();
    }

    /**
     * s as a double-quoted JavaScript string, ASCII only: quotes,
     * backslashes, « < », « > », « & » and every non-ASCII character are
     * escaped as \\uXXXX, so no text can close the script or the string.
     */
    static String jsString(String s) {
        StringBuilder b = new StringBuilder(s.length() + 2).append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c >= 0x20 && c < 0x7F && c != '"' && c != '\\' && c != '<' && c != '>' && c != '&') {
                b.append(c);
            } else {
                b.append(String.format(Locale.ROOT, "\\u%04x", (int) c));
            }
        }
        return b.append('"').toString();
    }
}
