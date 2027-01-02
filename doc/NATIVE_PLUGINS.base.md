<!---------------------------->
<!-- multilingual suffix: en, fr -->
<!-- no suffix: en -->
<!---------------------------->

<!-- [en] -->
# Native Capacitor plugins (custom)

These plugins are implemented in Java under `android/app/src/main/java/ca/erplibre/home/`
and registered in `MainActivity.java` through `registerPlugin(...)`.

---

## SshPlugin

**Files:**
- TS bridge: `src/plugins/sshPlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/SshPlugin.java`

**Library:** JSch (`com.jcraft:jsch:0.1.55`)

### API

| Method | Description |
|--------|-------------|
| `connect(opts)` | Opens a JSch SSH session. `authType: "password"` or `"key"`; `credential` is the password or the PEM key; `passphrase` optional. |
| `execute(opts)` | Runs a command in a `ChannelExec`. Fires `sshOutput` events in real time (stdout + stderr). Resolves with `{ exitCode }` at the end. |
| `disconnect()` | Closes the SSH session. |
| `addListener("sshOutput", fn)` | Listens to the output lines of the running command. `fn` receives `{ line: string; stream: "stdout" | "stderr" }`. |

### Usage pattern

```typescript
await SshPlugin.connect({ host, port, username, authType: "password", credential: password });

const listener = await SshPlugin.addListener("sshOutput", ({ line, stream }) => {
    console.log(`[${stream}] ${line}`);
});

const { exitCode } = await SshPlugin.execute({ command: "make install" });
await listener.remove();
await SshPlugin.disconnect();
```

---

## WhisperPlugin

**Files:**
- TS bridge: `src/plugins/whisperPlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/WhisperPlugin.java`

**Library:** whisper.cpp through NDK/JNI (the `WhisperLib` AAR is included in the Android project)

GGML models are stored in `{filesDir}/whisper/ggml-<model>.bin`.

### API

| Method | Description |
|--------|-------------|
| `isModelLoaded()` | Returns `{ loaded: boolean }` — whether a model is already in memory. |
| `loadModel({ model })` | Loads the GGML model into memory through `WhisperLib.initContext()`. |
| `getModelPath({ model })` | Returns `{ path: string; exists: boolean }` — the absolute path of the `.bin` on the device. Returns `exists: false` when only the `.partial` file is present. |
| `downloadModel({ model, url })` | Downloads in **WakeLock** mode (CPU/network stay awake with the screen off). For fresh downloads with a known `Content-Length`, uses 4 parallel HTTP Range connections (`ExecutorService` + positional `FileChannel`) to saturate the bandwidth. Resumes from the `.partial` file single-threaded. Fires `downloadProgress` events. Resolves with `{ path }`. |
| `downloadModelForeground({ model, url })` | Downloads through an **Android Foreground Service** with a persistent notification (Cancel button). Survives screen-off without a WakeLock. If the service is already running for the same model (e.g. after an Activity was recreated), reattaches the JS Promise instead of starting a second thread. Resolves with `{ path }`. |
| `getServiceStatus()` | Returns `{ downloading: boolean; model: string }` — the state of the Foreground Service. Used by the JS layer to reattach after an Activity was recreated. |
| `cancelDownload({ model? })` | Cancels the download of the named model, or every download when `model` is omitted. The `.partial` file is **kept** so a later resume is possible (WakeLock). Cancelled multi-threaded downloads delete the `.partial` (its data is incomplete and non-sequential). |
| `transcribe({ audioPath, lang? })` | Transcribes an audio file. `audioPath` is relative to `filesDir`. `lang` is a BCP-47 code (default `"fr"`). Resolves with `{ text }`. |
| `unloadModel()` | Frees the model from memory. |
| `deleteModel({ model })` | Deletes the `.bin` binary from disk (and the `.partial` when present). Unloads the model from memory when needed. |
| `addListener("progress", fn)` | Transcription progress. `fn` receives `{ ratio: number; text: string }`. |
| `addListener("downloadProgress", fn)` | Download progress (WakeLock and Foreground). `fn` receives `{ model: string; ratio: number; received: number; total: number }`. The `model` field lets events be routed when several models download in parallel. |

### Download modes

```
downloadModel()                    downloadModelForeground()
─────────────────────────────      ──────────────────────────────────────
Java background thread             Separate Android Foreground Service
PARTIAL_WAKE_LOCK WakeLock         Persistent notification + Cancel button
Parallel (4 HTTP Range threads)    Single-threaded (robust, files ≥ 1 GB)
.partial resume (single-threaded)  .partial resume
One OS notification per model      Single notification (NOTIF_ID 9001)
Per-model cancellation (flag)      Cancellation through ACTION_CANCEL Intent
```

### Multi-threaded download (WakeLock)

For fresh downloads (no `.partial` file) with a known `Content-Length`:

1. **Pre-allocation**: `RandomAccessFile.setLength(total)` reserves the disk space.
2. **4 threads**: each thread opens its own `HttpURLConnection` with `Range: bytes=X-Y` and writes through `FileChannel.write(ByteBuffer, position)` — with no overlap.
3. **Atomic progress**: `AtomicLong totalReceived` + `AtomicInteger notifPct` — one notification per percentage point, thread-safe.
4. **Failure**: if the server does not answer HTTP 206, the `.partial` is deleted and the Promise is rejected. The next call starts over single-threaded (no `.partial` → a fresh download).

### Why the download is native

Downloading through JavaScript (`fetch` + `btoa()`) allocated ~600 MB in the WebView for a 244 MB model (base64 overhead ×2.7), causing a silent OOM. The resulting file was truncated and `WhisperLib.initContext()` returned 0 (null pointer) with no explicit error message.

The answer is a Java `HttpURLConnection` on a background thread, streaming straight into a `FileOutputStream` in 64 KB chunks. No data goes through the WebView.

### Path normalisation for video

Capacitor exposes video files under a WebView scheme (`https://localhost/_capacitor_file_/...`). That path is not recognised by `File()` on the Java side. Two layers of normalisation are applied:

1. **TypeScript** (`NoteEntryVideoComponent.toNativePath()`) — strips the `https://localhost/_capacitor_file_` prefix (with or without the trailing underscore) before handing the path to the service.
2. **Java** (`WhisperPlugin.java`) — a native-side normalisation as a fallback, for any un-normalised path that reaches the plugin.

The original path (before normalisation) is kept only to be shown in the process debug log.

---

## OcrPlugin

**Files:**
- TS bridge: `src/plugins/ocrPlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/OcrPlugin.java`

**Library:** ML Kit Text Recognition (`com.google.mlkit:text-recognition`)

### API

| Method | Description |
|--------|-------------|
| `startScan(opts?)` | Starts the periodic analysis. `opts.intervalMs` controls the analysis rate (the default is set on the Java side). Fires `textDetected` events for every frame that contains text. |
| `stopScan()` | Stops the OCR analysis. |
| `addListener("textDetected", fn)` | Receives `{ blocks: TextBlock[] }` on every detection. |

### The `TextBlock` interface

```typescript
interface TextBlock {
    text: string;    // text detected in this block
    x: number;       // normalised left edge (0–1)
    y: number;       // normalised top edge (0–1)
    width: number;   // normalised width (0–1)
    height: number;  // normalised height (0–1)
}
```

### Typical use

The plugin is driven from the video camera component. The analysis runs at a regular interval on the rear camera stream, with no explicit frame capture.

---

## NetworkScanPlugin

**Files:**
- TS bridge: `src/plugins/networkScanPlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/NetworkScanPlugin.java`

### API

| Method | Description |
|--------|-------------|
| `scan({ timeoutMs? })` | Scans the local /24 subnet for SSH services (port 22). Fires `hostFound` events in real time. Resolves with `{ hosts: ScannedHost[] }` at the end. |
| `cancelScan()` | Cancels a running scan. |
| `addListener("hostFound", fn)` | Receives `{ host: string; port: number; banner: string }` for every machine found. |

### Implementation

- **Local IP detection**: `NetworkInterface.getNetworkInterfaces()` — no Android permission required (works over WiFi, Ethernet and USB tethering).
- **Parallel scan**: `Executors.newFixedThreadPool(50)` + `CountDownLatch(254)` to scan all 254 addresses of a /24 in parallel.
- **SSH detection**: `Socket.connect(InetSocketAddress, timeoutMs)` + reading the banner (an `"SSH-"` prefix confirms an SSH service).
- **Cancellation**: `AtomicBoolean isScanning` + `executor.shutdownNow()`.

### The `ScannedHost` interface

```typescript
interface ScannedHost {
    host: string;       // IPv4, e.g. "192.168.1.42"
    port: number;       // always 22
    banner: string;     // e.g. "SSH-2.0-OpenSSH_8.9p1 Ubuntu-3ubuntu0.6"
    hostname?: string;  // reverse DNS name when the local network has PTR records
}
```

---

## DeviceStatsPlugin

**Files:**
- TS bridge: `src/plugins/deviceStatsPlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/DeviceStatsPlugin.java`

A plugin that monitors system resources in real time (CPU, RAM, battery).
Used by `options_resources_component` to draw graphs refreshed at a configurable interval.

### API

| Method | Description |
|--------|-------------|
| `startPolling({ intervalMs })` | Starts collecting metrics at the given interval (ms). Fires `stats` events continuously. |
| `stopPolling()` | Stops the collection. |
| `addListener("stats", fn)` | Receives the metrics on every tick. `fn` receives `DeviceStats`. |

### The `DeviceStats` interface

```typescript
interface DeviceStats {
    cpuPercent:      number;   // overall CPU usage (0–100)
    ramUsedMb:       number;   // RAM used, in MB
    ramTotalMb:      number;   // total RAM, in MB
    batteryPercent:  number;   // battery level (0–100)
    batteryCharging: boolean;  // true when plugged in
}
```

### Implementation

- **CPU**: reads `/proc/stat` across two intervals — the `(total - idle) / total` difference as a percentage.
- **RAM**: `ActivityManager.MemoryInfo` — `totalMem` and `availMem` (subtracted to get `usedMem`).
- **Battery**: the `ACTION_BATTERY_CHANGED` `Intent` through `registerReceiver(null, ...)` — no permission required.
- **Polling**: a `Handler` + `Runnable` on the main thread; stopped cleanly by `stopPolling()` or when the plugin is destroyed.

---

## TrackRecorderPlugin

**Files:**
- TS bridge: `src/plugins/trackRecorderPlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/track/TrackRecorderPlugin.java`
  and `TrackRecorderService.java`

Records a GPS track in a `location` foreground service, so recording goes on
with the screen off or the app in the background.

### API

| Method | Description |
|--------|-------------|
| `start({ entryId })` | Starts recording for a note entry. Rejects `no_location_permission`, `already_recording`, `invalid_entry_id`, or `keystore_unavailable` when the journal cannot be opened. |
| `pause()` / `resume()` | Closes and opens a segment; the drawn line breaks at a pause. |
| `stop()` | Ends the recording and the foreground service. |
| `status()` | Returns `{ state, entryId, seq, distanceM, journalError }`; `state` is `idle`, `recording` or `paused`. |
| `readJournal({ entryId })` | Returns the points still in the journal. |
| `ackJournal({ entryId, upToSeq })` | Drops the points with `seq <= upToSeq`. |
| `addListener("point", fn)` | One event per kept point, while the app listens; `journaled` is false for a point the journal refused. |
| `addListener("stateChanged", fn)` | Fires on every transition, including the notification Stop action, and once more with `journalError` when the journal first refuses a point. |

### Permissions

`ACCESS_FINE_LOCATION` (checked by `start`; the app requests it), `FOREGROUND_SERVICE_LOCATION`
and `POST_NOTIFICATIONS` for the ongoing notification, which carries a Stop action.
A tap on the notification brings the app forward on `/map/track/<entryId>`, the map
open on the live track, through `ChatPushOpen.mapTrack` (see `chatPushOpen.ts`).

### Journal and recovery

Each kept point is first appended to a per-entry journal encrypted with
AES-256-GCM (12-byte IV, 128-bit tag), then emitted as `point`. The data key is
stored in `filesDir/track_journal.key`, sealed under a key held in the Android
Keystore (alias `erplibre_track_journal`), and unsealed once per process: a line
costs no Keystore call. Each line is `<seq> <base64>`, the `seq` in clear, so
`ackJournal` decrypts nothing. A Keystore entry that can no longer be used is
generated again; the lines sealed before are then lost.

The app stores the points in the note and calls `ackJournal`; after the process
is killed, `readJournal` returns what the app has not stored yet, so no point is
lost between the journal and the storage. When the journal refuses a point, the
point is still emitted with `journaled: false`, and the notification asks to keep
the app open: a point emitted while nothing listens is lost.

### Filter

A fix is dropped when its horizontal accuracy exceeds 30 m, or when it lies
less than 5 m from the last kept point of the same segment. GPS requests run
at a 1 s interval; the notification text refreshes every 10 s.

---

## MapTilesPlugin

**Files:**
- TS bridge: `src/plugins/mapTilesPlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/map/MapTilesPlugin.java`

Downloads map tiles and style assets into `filesDir/map_tiles` with the app's own
User-Agent (the WebView's would be refused by tile servers that require an
identified client). The offline layout is `<sourceId>/tiles/<styleSource>/<z>/<x>/<y>`,
`<sourceId>/glyphs/...`, `<sourceId>/sprite/...` and `<sourceId>/style/style.json`.

### API

| Method | Description |
|--------|-------------|
| `getRoot()` | Absolute path of the root, for `Capacitor.convertFileSrc`. |
| `download({ downloadId, dir, urlTemplate, tiles, userAgent, maxParallel })` | Resolves at once and downloads in the background. A tile already on disk is skipped, so repeating a download resumes it. HTTP 204/404 writes an empty file. Rejects `already_running`. |
| `downloadFile({ url, path, userAgent })` | Fetches one asset (style, TileJSON, glyph range, sprite); written only for a 2xx status. Resolves `{ status }`. |
| `cancel({ downloadId })` | Stops a download; `finished` follows. |
| `deleteTiles({ dir, tiles })` / `deleteDir({ dir })` | Removes tiles or a whole directory under the root. |
| `addListener("progress" \| "finished", fn)` | `fn` receives `{ downloadId, done, failed, bytes }`; `progress` is throttled to one event per 250 ms. |

### Limits

- Every `dir` and `path` is relative to the root; a path climbing out of it is rejected (`invalid_arguments`).
- URLs must be `https://`.
- At most 16 tiles in parallel; 30 s timeout per request.
- A source states its own limits. The OpenFreeMap preset allows 3,000 tiles and
  50 MB per download part, so a larger zone is split into parts. The OpenStreetMap
  source refuses downloads, as its tile usage policy forbids bulk fetching.

---

<!-- [fr] -->
# Plugins Capacitor natifs (custom)

Ces plugins sont implémentés en Java dans `android/app/src/main/java/ca/erplibre/home/`
et enregistrés dans `MainActivity.java` via `registerPlugin(...)`.

---

## SshPlugin

**Fichiers :**
- Bridge TS : `src/plugins/sshPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/SshPlugin.java`

**Bibliothèque :** JSch (`com.jcraft:jsch:0.1.55`)

### API

| Méthode | Description |
|---------|-------------|
| `connect(opts)` | Ouvre une session JSch SSH. `authType: "password"` ou `"key"` ; `credential` est le mot de passe ou la clé PEM ; `passphrase` optionnel. |
| `execute(opts)` | Exécute une commande dans un `ChannelExec`. Fire des événements `sshOutput` en temps réel (stdout + stderr). Résout avec `{ exitCode }` à la fin. |
| `disconnect()` | Ferme la session SSH. |
| `addListener("sshOutput", fn)` | Écoute les lignes de sortie de la commande en cours. `fn` reçoit `{ line: string; stream: "stdout" | "stderr" }`. |

### Pattern d'utilisation

```typescript
await SshPlugin.connect({ host, port, username, authType: "password", credential: password });

const listener = await SshPlugin.addListener("sshOutput", ({ line, stream }) => {
    console.log(`[${stream}] ${line}`);
});

const { exitCode } = await SshPlugin.execute({ command: "make install" });
await listener.remove();
await SshPlugin.disconnect();
```

---

## WhisperPlugin

**Fichiers :**
- Bridge TS : `src/plugins/whisperPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/WhisperPlugin.java`

**Bibliothèque :** whisper.cpp via NDK/JNI (`WhisperLib` AAR inclus dans le projet Android)

Les modèles GGML sont stockés dans `{filesDir}/whisper/ggml-<model>.bin`.

### API

| Méthode | Description |
|---------|-------------|
| `isModelLoaded()` | Retourne `{ loaded: boolean }` — si un modèle est déjà en mémoire. |
| `loadModel({ model })` | Charge le modèle GGML en mémoire via `WhisperLib.initContext()`. |
| `getModelPath({ model })` | Retourne `{ path: string; exists: boolean }` — chemin absolu du `.bin` sur l'appareil. Renvoie `exists: false` si seul le fichier `.partial` est présent. |
| `downloadModel({ model, url })` | Télécharge en mode **WakeLock** (CPU/réseau actifs même écran éteint). Pour les téléchargements frais avec `Content-Length` connu, utilise 4 connexions HTTP Range en parallèle (`ExecutorService` + `FileChannel` positionnel) pour saturer la bande passante. Reprise depuis le fichier `.partial` en mono-thread. Fire des événements `downloadProgress`. Résout avec `{ path }`. |
| `downloadModelForeground({ model, url })` | Télécharge via un **Android Foreground Service** avec une notification persistante (bouton Annuler). Survit à l'extinction de l'écran sans WakeLock. Si le service est déjà actif pour le même modèle (ex : après recréation d'Activity), ré-attache la Promise JS sans démarrer un second thread. Résout avec `{ path }`. |
| `getServiceStatus()` | Retourne `{ downloading: boolean; model: string }` — état du Foreground Service. Utilisé par la couche JS pour se ré-attacher après une recréation d'Activity. |
| `cancelDownload({ model? })` | Annule le téléchargement du modèle indiqué, ou tous les téléchargements si `model` est omis. Le fichier `.partial` est **conservé** pour permettre une reprise ultérieure (WakeLock). Les téléchargements multi-thread annulés suppriment le `.partial` (données incomplètes non-séquentielles). |
| `transcribe({ audioPath, lang? })` | Transcrit un fichier audio. `audioPath` est relatif à `filesDir`. `lang` est un code BCP-47 (défaut `"fr"`). Résout avec `{ text }`. |
| `unloadModel()` | Libère le modèle de la mémoire. |
| `deleteModel({ model })` | Supprime le binaire `.bin` du disque (et le `.partial` si présent). Décharge le modèle de la mémoire si nécessaire. |
| `addListener("progress", fn)` | Progression de la transcription. `fn` reçoit `{ ratio: number; text: string }`. |
| `addListener("downloadProgress", fn)` | Progression du téléchargement (WakeLock et Foreground). `fn` reçoit `{ model: string; ratio: number; received: number; total: number }`. Le champ `model` permet de router les événements quand plusieurs modèles se téléchargent en parallèle. |

### Modes de téléchargement

```
downloadModel()                    downloadModelForeground()
─────────────────────────────      ──────────────────────────────────────
Thread background Java             Android Foreground Service séparé
WakeLock PARTIAL_WAKE_LOCK         Notification persistante + bouton Annuler
Parallèle (4 threads HTTP Range)   Mono-thread (robuste, fichiers ≥ 1 Go)
Reprise .partial (mono-thread)     Reprise .partial
Notifications OS par modèle        Notification unique (NOTIF_ID 9001)
Annulation par-modèle (flag)       Annulation via Intent ACTION_CANCEL
```

### Téléchargement multi-thread (WakeLock)

Pour les téléchargements frais (aucun fichier `.partial`) avec `Content-Length` connu :

1. **Pré-allocation** : `RandomAccessFile.setLength(total)` réserve l'espace disque.
2. **4 threads** : chaque thread ouvre sa propre `HttpURLConnection` avec `Range: bytes=X-Y` et écrit via `FileChannel.write(ByteBuffer, position)` — sans superposition.
3. **Progression atomique** : `AtomicLong totalReceived` + `AtomicInteger notifPct` — une seule notification par point de pourcentage, thread-safe.
4. **Échec** : si le serveur ne retourne pas HTTP 206, le `.partial` est supprimé et la Promise est rejetée. Le prochain appel recommence en mono-thread (pas de `.partial` → nouveau téléchargement).

### Pourquoi le téléchargement est natif

Le téléchargement via JavaScript (`fetch` + `btoa()`) allouait ~600 Mo en WebView pour un modèle de 244 Mo (base64 overhead ×2.7), causant un OOM silencieux. Le fichier résultant était tronqué et `WhisperLib.initContext()` retournait 0 (null pointer) sans message d'erreur explicite.

La solution est un `HttpURLConnection` Java en thread background, streaming direct vers `FileOutputStream` en chunks de 64 KB. Aucune donnée ne transite par la WebView.

### Normalisation de chemin pour la vidéo

Capacitor expose les fichiers vidéo sous un schéma WebView (`https://localhost/_capacitor_file_/...`). Ce chemin n'est pas reconnu par `File()` côté Java. Deux couches de normalisation sont appliquées :

1. **TypeScript** (`NoteEntryVideoComponent.toNativePath()`) — retire le préfixe `https://localhost/_capacitor_file_` (avec ou sans underscore terminal) avant de passer le chemin au service.
2. **Java** (`WhisperPlugin.java`) — normalisation côté natif en secours, pour les chemins non normalisés qui atteindraient le plugin.

Le chemin original (avant normalisation) est conservé uniquement pour l'affichage dans le log de débogage du processus.

---

## OcrPlugin

**Fichiers :**
- Bridge TS : `src/plugins/ocrPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/OcrPlugin.java`

**Bibliothèque :** ML Kit Text Recognition (`com.google.mlkit:text-recognition`)

### API

| Méthode | Description |
|---------|-------------|
| `startScan(opts?)` | Démarre l'analyse périodique. `opts.intervalMs` contrôle la fréquence d'analyse (défaut défini côté Java). Fire des événements `textDetected` à chaque frame contenant du texte. |
| `stopScan()` | Arrête l'analyse OCR. |
| `addListener("textDetected", fn)` | Reçoit `{ blocks: TextBlock[] }` à chaque détection. |

### Interface `TextBlock`

```typescript
interface TextBlock {
    text: string;    // texte détecté dans ce bloc
    x: number;       // bord gauche normalisé (0–1)
    y: number;       // bord haut normalisé (0–1)
    width: number;   // largeur normalisée (0–1)
    height: number;  // hauteur normalisée (0–1)
}
```

### Usage typique

Le plugin est utilisé depuis le composant caméra vidéo. L'analyse se fait à intervalle régulier sur le flux de la caméra arrière, sans capture explicite de frame.

---

## NetworkScanPlugin

**Fichiers :**
- Bridge TS : `src/plugins/networkScanPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/NetworkScanPlugin.java`

### API

| Méthode | Description |
|---------|-------------|
| `scan({ timeoutMs? })` | Scanne le sous-réseau /24 local pour les services SSH (port 22). Fire des événements `hostFound` en temps réel. Résout avec `{ hosts: ScannedHost[] }` à la fin. |
| `cancelScan()` | Annule un scan en cours. |
| `addListener("hostFound", fn)` | Reçoit `{ host: string; port: number; banner: string }` pour chaque machine découverte. |

### Implémentation

- **Détection de l'IP locale** : `NetworkInterface.getNetworkInterfaces()` — aucune permission Android requise (fonctionne sur WiFi, Ethernet, USB-tethering).
- **Scan parallèle** : `Executors.newFixedThreadPool(50)` + `CountDownLatch(254)` pour scanner les 254 adresses d'un /24 en parallèle.
- **Détection SSH** : `Socket.connect(InetSocketAddress, timeoutMs)` + lecture de la bannière (`"SSH-"` prefix confirme un service SSH).
- **Annulation** : `AtomicBoolean isScanning` + `executor.shutdownNow()`.

### Interface `ScannedHost`

```typescript
interface ScannedHost {
    host: string;       // IPv4, ex: "192.168.1.42"
    port: number;       // toujours 22
    banner: string;     // ex: "SSH-2.0-OpenSSH_8.9p1 Ubuntu-3ubuntu0.6"
    hostname?: string;  // nom DNS inversé si le réseau local a des enregistrements PTR
}
```

---

## DeviceStatsPlugin

**Fichiers :**
- Bridge TS : `src/plugins/deviceStatsPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/DeviceStatsPlugin.java`

Plugin de surveillance des ressources système en temps réel (CPU, RAM, batterie).
Utilisé par `options_resources_component` pour afficher des graphiques mis à jour à intervalle configurable.

### API

| Méthode | Description |
|---------|-------------|
| `startPolling({ intervalMs })` | Démarre la collecte des métriques à l'intervalle donné (ms). Fire des événements `stats` en continu. |
| `stopPolling()` | Arrête la collecte. |
| `addListener("stats", fn)` | Reçoit les métriques à chaque tick. `fn` reçoit `DeviceStats`. |

### Interface `DeviceStats`

```typescript
interface DeviceStats {
    cpuPercent:      number;   // utilisation CPU globale (0–100)
    ramUsedMb:       number;   // RAM utilisée en Mo
    ramTotalMb:      number;   // RAM totale en Mo
    batteryPercent:  number;   // niveau batterie (0–100)
    batteryCharging: boolean;  // vrai si branché
}
```

### Implémentation

- **CPU** : lecture de `/proc/stat` entre deux intervalles — différence `(total - idle) / total` en pourcentage.
- **RAM** : `ActivityManager.MemoryInfo` — `totalMem` et `availMem` (soustraction pour `usedMem`).
- **Batterie** : `Intent` `ACTION_BATTERY_CHANGED` via `registerReceiver(null, ...)` — sans permission requise.
- **Polling** : `Handler` + `Runnable` sur le thread principal ; stoppé proprement par `stopPolling()` ou destruction du plugin.

---


## TrackRecorderPlugin

**Fichiers :**
- Bridge TS : `src/plugins/trackRecorderPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/track/TrackRecorderPlugin.java`
  et `TrackRecorderService.java`

Enregistre une trace GPS dans un service de premier plan `location` : l'enregistrement
continue écran éteint ou application en arrière-plan.

### API

| Méthode | Description |
|---------|-------------|
| `start({ entryId })` | Démarre l'enregistrement pour une entrée de note. Rejette `no_location_permission`, `already_recording`, `invalid_entry_id`, ou `keystore_unavailable` si le journal ne peut être ouvert. |
| `pause()` / `resume()` | Ferme et ouvre un segment ; la ligne dessinée se coupe à la pause. |
| `stop()` | Termine l'enregistrement et le service de premier plan. |
| `status()` | Retourne `{ state, entryId, seq, distanceM, journalError }` ; `state` vaut `idle`, `recording` ou `paused`. |
| `readJournal({ entryId })` | Retourne les points encore dans le journal. |
| `ackJournal({ entryId, upToSeq })` | Supprime les points dont `seq <= upToSeq`. |
| `addListener("point", fn)` | Un événement par point conservé, tant que l'application écoute ; `journaled` vaut false pour un point que le journal a refusé. |
| `addListener("stateChanged", fn)` | Se déclenche à chaque transition, y compris l'action Stop de la notification, et une fois de plus avec `journalError` quand le journal refuse un premier point. |

### Permissions

`ACCESS_FINE_LOCATION` (vérifiée par `start` ; l'application la demande), `FOREGROUND_SERVICE_LOCATION`
et `POST_NOTIFICATIONS` pour la notification permanente, qui porte une action Stop.
Un toucher sur la notification ramène l'application sur `/map/track/<entryId>`, la carte
ouverte sur la trace en direct, par `ChatPushOpen.mapTrack` (voir `chatPushOpen.ts`).

### Journal et reprise

Chaque point conservé est d'abord ajouté à un journal par entrée, chiffré en
AES-256-GCM (IV de 12 octets, étiquette de 128 bits), puis émis en `point`. La clé de
données est rangée dans `filesDir/track_journal.key`, scellée par une clé détenue dans
l'Android Keystore (alias `erplibre_track_journal`), et descellée une fois par
processus : une ligne ne coûte aucun appel au Keystore. Chaque ligne est
`<seq> <base64>`, le `seq` en clair, si bien que `ackJournal` ne déchiffre rien. Une
entrée du Keystore devenue inutilisable est générée à nouveau ; les lignes scellées
avant sont alors perdues.

L'application range les points dans la note et appelle `ackJournal` ; après la mort du
processus, `readJournal` retourne ce que l'application n'a pas encore rangé : aucun
point ne se perd entre le journal et le stockage. Quand le journal refuse un point, le
point est tout de même émis avec `journaled: false`, et la notification demande de
garder l'application ouverte : un point émis sans personne à l'écoute est perdu.

### Filtre

Un relevé est écarté si sa précision horizontale dépasse 30 m, ou s'il se trouve à moins
de 5 m du dernier point conservé du même segment. Les requêtes GPS tournent à 1 s
d'intervalle ; le texte de la notification se rafraîchit toutes les 10 s.

---

## MapTilesPlugin

**Fichiers :**
- Bridge TS : `src/plugins/mapTilesPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/map/MapTilesPlugin.java`

Télécharge les tuiles de carte et les ressources de style dans `filesDir/map_tiles` avec le
User-Agent propre à l'application (celui du WebView serait refusé par les serveurs de tuiles
qui exigent un client identifié). L'arborescence hors ligne est `<sourceId>/tiles/<sourceStyle>/<z>/<x>/<y>`,
`<sourceId>/glyphs/...`, `<sourceId>/sprite/...` et `<sourceId>/style/style.json`.

### API

| Méthode | Description |
|---------|-------------|
| `getRoot()` | Chemin absolu de la racine, pour `Capacitor.convertFileSrc`. |
| `download({ downloadId, dir, urlTemplate, tiles, userAgent, maxParallel })` | Résout aussitôt et télécharge en arrière-plan. Une tuile déjà sur disque est sautée : relancer un téléchargement le reprend. Un HTTP 204/404 écrit un fichier vide. Rejette `already_running`. |
| `downloadFile({ url, path, userAgent })` | Récupère une ressource (style, TileJSON, plage de glyphes, sprite) ; écrite seulement pour un statut 2xx. Résout `{ status }`. |
| `cancel({ downloadId })` | Arrête un téléchargement ; `finished` suit. |
| `deleteTiles({ dir, tiles })` / `deleteDir({ dir })` | Supprime des tuiles ou un répertoire entier sous la racine. |
| `addListener("progress" \| "finished", fn)` | `fn` reçoit `{ downloadId, done, failed, bytes }` ; `progress` est limité à un événement par 250 ms. |

### Limites

- Tout `dir` et `path` est relatif à la racine ; un chemin qui en sort est rejeté (`invalid_arguments`).
- Les URL doivent être en `https://`.
- Au plus 16 tuiles en parallèle ; délai de 30 s par requête.
- Une source déclare ses propres limites. Le préréglage OpenFreeMap autorise 3 000 tuiles
  et 50 Mo par partie de téléchargement : une zone plus grande est découpée en parties.
  La source OpenStreetMap refuse les téléchargements, sa politique d'usage des tuiles
  interdisant la récupération en masse.

---

<!-- [en] -->
## MarianPlugin

**Fichiers :**
- Bridge TS : `src/plugins/marianPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/MarianPlugin.java`
- JNI bridge : `android/app/src/main/java/ca/erplibre/home/MarianLib.java`
- Native library : `libmarian_jni.so` (built via NDK from `android/app/src/main/cpp/`)

**Libraries :**
- ONNX Runtime Android (`com.microsoft.onnxruntime:onnxruntime-android:1.20.0`)
- SentencePiece (Google) — JNI, must be cloned manually (see Build note below)

On-device FR↔EN translation using Helsinki-NLP MarianMT ONNX models. No internet connection
and no external server are required at inference time. All model files are stored in
`{filesDir}/marian/{model}/`.

### JNI bridge (`MarianLib`)

`MarianLib.java` wraps `libmarian_jni.so`. It exposes four native methods
(`loadModel`, `freeModel`, `encode`, `decode`) and a static `isAvailable()` guard that
returns `false` when the library failed to load (sentencepiece not compiled). The plugin
checks `isAvailable()` at the start of every `translate` call and rejects with an actionable
message if the library is absent.

### API

| Method | Description |
|--------|-------------|
| `isModelDownloaded({ model })` | Returns `{ exists: boolean }`. True when all four model files (`encoder.onnx`, `decoder.onnx`, `source.spm`, `target.spm`) are present on disk. |
| `downloadModel({ model })` | Download all four model files sequentially with HTTP Range resume support. Fires `downloadProgress` events. Rejects if the model key is unknown or the download is cancelled. |
| `translate({ text, model })` | Tokenise with SentencePiece, run the ONNX encoder, then beam-search decode (beam width 4) with the ONNX decoder. Returns `{ text: string }`. Rejects if the native library is unavailable or the model is not downloaded. |
| `deleteModel({ model })` | Delete all model files for the variant. Unloads ORT sessions if that variant is currently loaded in memory. |
| `cancelDownload()` | Set the cancel flag. The download thread checks it between files and after each 64 KB chunk. |
| `addListener("downloadProgress", fn)` | Per-file download progress. See `MarianDownloadProgress` interface below. |

### Model variants

| Model key | Direction | Quality (1–5) | Speed (1–5) | Size | Recommended |
|-----------|-----------|:---:|:---:|------|:-----------:|
| `fr-en-tiny` | FR → EN | 2 | 5 | ~82 MB | No |
| `fr-en-base` | FR → EN | 3 | 3 | ~182 MB | Yes |
| `en-fr-tiny` | EN → FR | 2 | 5 | ~82 MB | No |
| `en-fr-base` | EN → FR | 3 | 3 | ~182 MB | Yes |

`tiny` variants use int8 quantized ONNX models (`encoder_model_quantized.onnx`).
`base` variants use float32 models (`encoder_model.onnx`). ONNX files come from
`Xenova/opus-mt-*` on HuggingFace; SentencePiece vocabularies come from
`Helsinki-NLP/opus-mt-*`.

### `downloadProgress` event

```typescript
interface MarianDownloadProgress {
    model:         MarianModel;  // e.g. "fr-en-base"
    file:          string;       // "encoder.onnx" | "decoder.onnx" | "source.spm" | "target.spm"
    percent:       number;       // 0–100
    receivedBytes: number;
    totalBytes:    number;
}
```

Files are downloaded sequentially. The `file` field identifies which of the four files is
currently downloading.

### TypeScript usage example

```typescript
import { MarianPlugin } from "../plugins/marianPlugin";

const { exists } = await MarianPlugin.isModelDownloaded({ model: "fr-en-base" });

if (!exists) {
    const listener = await MarianPlugin.addListener("downloadProgress", (e) => {
        console.log(`${e.file}: ${e.percent}%`);
    });
    await MarianPlugin.downloadModel({ model: "fr-en-base" });
    await listener.remove();
}

const { text } = await MarianPlugin.translate({
    text: "Bonjour le monde",
    model: "fr-en-base",
});
// text → "Hello world"
```

### Build note: SentencePiece NDK dependency

The SentencePiece source tree must be present before building the app;
`install-android.sh` clones it at the tag it pins:

```bash
git clone --depth=1 --branch v0.2.3 https://github.com/google/sentencepiece \
    android/app/src/main/cpp/sentencepiece
```

`android/app/src/main/cpp/CMakeLists.txt` expects this directory to be present. If it is
absent, `libmarian_jni.so` is not built, `MarianLib.isAvailable()` returns `false` at
runtime, and all `translate` calls are rejected gracefully. Download and model management
still work without the native library.

SentencePiece `v0.2.3` fetches protobuf and flatbuffers, and needs a `protoc` and a `flatc`
built for the host, in the exact versions it fetches: see « Host protoc and flatc » in
[BUILD.md](BUILD.md). One with protobuf-lite embedded, such as `v0.2.1`, needs neither.

### Known limitations

- **Android only.** `MarianPlugin` is not registered on iOS or in the browser.
  `TranslationService` checks `Capacitor.isNativePlatform()` before calling the plugin and
  rejects with a clear message otherwise.
- **ORT direct `ByteBuffer` requirement.** ORT JNI on Android requires native-order direct
  `ByteBuffer`s for float and long tensors; heap-allocated arrays cause silent data
  corruption or JNI errors. All tensor construction in the plugin uses
  `ByteBuffer.allocateDirect(...).order(ByteOrder.nativeOrder())`.
- **Single model in memory.** Only one variant is kept loaded at a time. Switching variants
  triggers a full session reload (encoder + decoder ORT sessions + two SentencePiece
  models).
- **Single-threaded executor.** Downloads and translations share one `ExecutorService`. A
  translation request queued while a download is in progress will wait until all four files
  finish.

<!-- [fr] -->
## MarianPlugin

**Fichiers :**
- Bridge TS : `src/plugins/marianPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/MarianPlugin.java`
- Pont JNI : `android/app/src/main/java/ca/erplibre/home/MarianLib.java`
- Bibliothèque native : `libmarian_jni.so` (compilée par le NDK depuis `android/app/src/main/cpp/`)

**Bibliothèques :**
- ONNX Runtime Android (`com.microsoft.onnxruntime:onnxruntime-android:1.20.0`)
- SentencePiece (Google) — JNI, à cloner manuellement (voir la note de compilation ci-dessous)

Traduction FR↔EN sur l'appareil, avec les modèles ONNX MarianMT de Helsinki-NLP. Aucune
connexion Internet ni serveur externe n'est nécessaire à l'inférence. Tous les fichiers de
modèle sont stockés dans `{filesDir}/marian/{model}/`.

### Pont JNI (`MarianLib`)

`MarianLib.java` enveloppe `libmarian_jni.so`. Il expose quatre méthodes natives
(`loadModel`, `freeModel`, `encode`, `decode`) et un garde statique `isAvailable()` qui
renvoie `false` quand la bibliothèque n'a pas pu être chargée (sentencepiece non compilé).
Le plugin vérifie `isAvailable()` au début de chaque appel à `translate` et rejette avec un
message actionnable si la bibliothèque est absente.

### API

| Méthode | Description |
|---------|-------------|
| `isModelDownloaded({ model })` | Renvoie `{ exists: boolean }`. Vrai quand les quatre fichiers du modèle (`encoder.onnx`, `decoder.onnx`, `source.spm`, `target.spm`) sont présents sur le disque. |
| `downloadModel({ model })` | Télécharge les quatre fichiers séquentiellement, avec reprise par HTTP Range. Fire des événements `downloadProgress`. Rejette si la clé de modèle est inconnue ou si le téléchargement est annulé. |
| `translate({ text, model })` | Tokenise avec SentencePiece, exécute l'encodeur ONNX, puis décode par recherche en faisceau (largeur 4) avec le décodeur ONNX. Renvoie `{ text: string }`. Rejette si la bibliothèque native est indisponible ou si le modèle n'est pas téléchargé. |
| `deleteModel({ model })` | Supprime tous les fichiers de la variante. Libère les sessions ORT si cette variante est chargée en mémoire. |
| `cancelDownload()` | Lève le drapeau d'annulation. Le thread de téléchargement le vérifie entre les fichiers et après chaque bloc de 64 Ko. |
| `addListener("downloadProgress", fn)` | Progression par fichier. Voir l'interface `MarianDownloadProgress` ci-dessous. |

### Variantes de modèle

| Clé de modèle | Direction | Qualité (1–5) | Vitesse (1–5) | Taille | Recommandé |
|---------------|-----------|:---:|:---:|--------|:----------:|
| `fr-en-tiny` | FR → EN | 2 | 5 | ~82 Mo | Non |
| `fr-en-base` | FR → EN | 3 | 3 | ~182 Mo | Oui |
| `en-fr-tiny` | EN → FR | 2 | 5 | ~82 Mo | Non |
| `en-fr-base` | EN → FR | 3 | 3 | ~182 Mo | Oui |

Les variantes `tiny` utilisent des modèles ONNX quantifiés en int8
(`encoder_model_quantized.onnx`). Les variantes `base` utilisent des modèles float32
(`encoder_model.onnx`). Les fichiers ONNX viennent de `Xenova/opus-mt-*` sur HuggingFace ;
les vocabulaires SentencePiece viennent de `Helsinki-NLP/opus-mt-*`.

### Événement `downloadProgress`

```typescript
interface MarianDownloadProgress {
    model:         MarianModel;  // ex. "fr-en-base"
    file:          string;       // "encoder.onnx" | "decoder.onnx" | "source.spm" | "target.spm"
    percent:       number;       // 0–100
    receivedBytes: number;
    totalBytes:    number;
}
```

Les fichiers sont téléchargés séquentiellement. Le champ `file` indique lequel des quatre
est en cours de téléchargement.

### Exemple d'utilisation TypeScript

```typescript
import { MarianPlugin } from "../plugins/marianPlugin";

const { exists } = await MarianPlugin.isModelDownloaded({ model: "fr-en-base" });

if (!exists) {
    const listener = await MarianPlugin.addListener("downloadProgress", (e) => {
        console.log(`${e.file}: ${e.percent}%`);
    });
    await MarianPlugin.downloadModel({ model: "fr-en-base" });
    await listener.remove();
}

const { text } = await MarianPlugin.translate({
    text: "Bonjour le monde",
    model: "fr-en-base",
});
// text → "Hello world"
```

### Note de compilation : la dépendance NDK SentencePiece

L'arborescence source de SentencePiece doit être présente avant de compiler l'application ;
`install-android.sh` la clone au tag qu'il fige :

```bash
git clone --depth=1 --branch v0.2.3 https://github.com/google/sentencepiece \
    android/app/src/main/cpp/sentencepiece
```

`android/app/src/main/cpp/CMakeLists.txt` attend la présence de ce répertoire. S'il est
absent, `libmarian_jni.so` n'est pas compilée, `MarianLib.isAvailable()` renvoie `false` à
l'exécution, et tous les appels à `translate` sont rejetés proprement. Le téléchargement et
la gestion des modèles fonctionnent malgré tout sans la bibliothèque native.

SentencePiece `v0.2.3` récupère protobuf et flatbuffers, et exige un `protoc` et un `flatc`
construits pour l'hôte, dans les versions exactes qu'il récupère : voir « protoc et flatc
hôtes » dans [BUILD.fr.md](BUILD.fr.md). Celui qui embarque protobuf-lite, comme `v0.2.1`,
n'en exige aucun.

### Limites connues

- **Android seulement.** `MarianPlugin` n'est pas enregistré sur iOS ni dans le navigateur.
  `TranslationService` vérifie `Capacitor.isNativePlatform()` avant d'appeler le plugin et
  rejette avec un message clair sinon.
- **ORT exige des `ByteBuffer` directs.** ORT JNI sur Android exige des `ByteBuffer` directs
  en ordre natif pour les tenseurs float et long ; des tableaux alloués sur le tas
  provoquent une corruption silencieuse des données ou des erreurs JNI. Toute construction
  de tenseur dans le plugin passe par
  `ByteBuffer.allocateDirect(...).order(ByteOrder.nativeOrder())`.
- **Un seul modèle en mémoire.** Une seule variante reste chargée à la fois. Changer de
  variante déclenche un rechargement complet des sessions (sessions ORT encodeur et
  décodeur, plus deux modèles SentencePiece).
- **Exécuteur mono-thread.** Les téléchargements et les traductions partagent un unique
  `ExecutorService`. Une demande de traduction mise en file pendant un téléchargement
  attendra la fin des quatre fichiers.

<!-- [en] -->
---

## StreamDeckPlugin

**Files:**
- TS bridge: `src/plugins/streamDeckPlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/streamdeck/`
- USB filter: `android/app/src/main/res/xml/streamdeck_devices.xml`

**Library:** the native Android USB Host API (`UsbManager`, `UsbDeviceConnection`, `bulkTransfer`, `controlTransfer`).

**Supported models:** Elgato Stream Deck Original v1 (`0x0060`), Mini
(`0x0063`), XL (`0x006c`), XL v2 (`0x008f`), Original v2 (`0x006d`),
MK.2 (`0x0080`), Plus (`0x0084`), Neo (`0x009a`). Vendor `0x0fd9`.

### API

| Method | Description |
|--------|-------------|
| `listDecks()` | Returns every known deck, each with its capabilities (keys/dials/lcd/infobars/touchpoints). |
| `getDeckInfo({deckId})` | Detail of one deck (model, rows/cols, keyImage, dials, lcd…). |
| `requestPermission({deckId?})` | Asks the OS for USB permission on one deck or, without `deckId`, on every attached Stream Deck (the only way to reach a deck whose serial Android still hides). Resolves `{granted, results}` once every device has an outcome: `granted` is true only when all are; each result gives `deviceName`, `deckId`, `granted` and `outcome` (`already_granted` without a dialog, `granted`, `denied`, `timeout` after 30 s, `error`). A granted deck that is not open is opened and announced by `deckConnected`. Rejects `no_stream_deck` / `no_such_deck:<id>`. |
| `reset({deckId})` | Clears every key image. Rejected at once with `control_pipe_down` when `controlPipeOk` is false, but for one short try every 5 s. |
| `setBrightness({deckId, percent})` | Brightness 0..100. Rejected at once with `control_pipe_down` when `controlPipeOk` is false, but for one short try every 5 s. |
| `setNeoLeds({shown, idle, flash, flashMs, brightness, music, sensitivity, colours, glow, glowWhenUsable, offsetMs})` | Neo only — what the LEDs of the two touch points show, on every open Neo and on each one connected later; `idle` and `flash` are `[left, right]` colours as `0xRRGGBB` (the glow at rest and the flash), `brightness` 0..100 scales them, `shown` false keeps both black. `glow` is each side's glow whatever the page read, which `glowWhenUsable` shows only on a side whose track change leads somewhere, read from the queue by the plugin itself while the media keys run natively (« Screen off: native media and page keys »). `music` (`off`, `spectrum`, `split`, `pulse`, `level`) lets the song playing in the app's player colour both in place of their glow, `sensitivity` 0..100 lighting a quiet passage more and `colours` giving the full colours `level` scales: the player's audio sink tees its PCM into `PlaybackLevels` (no microphone, no permission), analysed only while a Neo shows the music; `offsetMs` (0..400, 150 when absent) is the light/sound offset, how long after the tee hears a buffer its frames are due. A touch point is key `keyCount + index` and takes feature report `03 06 key r g b`. The writes run on their own thread, only for the LEDs that changed, at most once every 50 ms per Neo. Resolves at once. |
| `flashNeoLed({index})` | Neo only — flashes the LED of touch point `index` (0 left, 1 right) in its `flash` colour for `flashMs`, at full strength whatever `brightness`, then back to its glow. Resolves at once. |
| `setKeyImage({deckId, key, bytes, format})` | Pushes an image. `bytes` is base64. `format = "jpeg"` for v2+/MK.2/XL/Plus/Neo, `"png"` for v1/Mini (Java produces the rotated BMP). Resolves `{dropped: true}` when a newer image was pushed for the same key in the meantime. |
| `setKeyImagesBatch({deckId, format, entries})` | Queues every `{key, bytes}` of `entries` with no Promise per key, for camera streaming. Resolves `{queued, dropped}` once they are decoded and queued, not when USB completes. An entry that fails later is sent as `writeFailed`. |
| `clearKey({deckId, key})` | Paints the key black at its native size → the key goes dark. |
| `clearAllKeys({deckId})` | Same as `reset`. |
| `setLcdImage({deckId, bytes})` | Plus only — a full 800×100 JPEG. |
| `setLcdRegion({deckId, x, y, w, h, bytes})` | Plus only — a JPEG for a partial region. |
| `setInfoBar({deckId, index, bytes})` | Neo only — a 248×58 JPEG on the info screen. The Neo has a single screen; `index` must be 0 (forward compatibility with future models). The screen is mounted like the keys: send the image rotated 180°. |
| `setNativeMediaKeys({deckId, pages, page, blank?, strings?, touch?})` | Every page of the layout the deck shows, for the screen off (`NativeKeyMap`, 10 pages at most): `pages[i].keys` is `[{key, action, faces, page?, now?, tag?}]`, empty keys left out; `faces` holds one image per state the key can show (`playing`/`paused`, `on`/`off`, `off`/`all`/`one`, else `default`) in `setKeyImage`'s format; `page` is a `page_go` key's page, `now` the state a shuffle or repeat key shows, used while the plugin has no player, `tag` an album key's media tag text, absent for an album the library reports missing or ambiguous. `blank` is an empty key's image, `page` the page the deck shows: while the plugin runs the keys, it keeps its own page. Replaces the deck's layout; an empty `pages` forgets it. `strings.trackOf`, « Track {index} of {count} » in the app's language, is what the Neo strip drawn natively shows. `touch` true hands the Neo's touch points too (previous and next track); a deck without touch points ignores it. See « Screen off: native media and page keys ». Resolves `{keys, pages, page}` (`page` -1 once forgotten). |
| `setNativePage({deckId, page})` | The page the deck shows, as the app turns it while it runs; ignored while the plugin runs the keys. Resolves `{page}`, the page the deck shows, -1 without a layout. |
| `nativeKeysState()` | Resolves `{active, pages}`: whether the plugin runs the keys now, and the page each deck shows, by `deckId`, as `nativeKeys` reports them. |
| `getPowerOptions()` | Resolves `{showOverLockScreen, keepAwake}`, both `false` until the user turns them on. |
| `setPowerOptions({showOverLockScreen?, keepAwake?})` | Stores the fields given and leaves the others; resolves with both. `keepAwake` — a partial wake lock and a 700 ms USB heartbeat while a deck is open, the lock also while a self-closed deck waits to be reopened — applies at once to the open decks. `showOverLockScreen` lets a launch caused by the deck (a USB attach, or a key press relaunch) show the app over the lock screen, except while `setWakeOnKeyPress`'s `screenOff` is false, and is the only way a deck key press turns the screen on. The app couples `keepAwake` with the deck's choice for the phone's sleep in the Sleep section (dark, lit with every key, lit for music, lit for music with the Neo's lights), which arms `setWakeOnKeyPress`: every lit choice needs `keepAwake` and turn it on first, and stay as they were when `keepAwake` stays off; turning `keepAwake` off sets the deck back to dark first. App boot arms `setWakeOnKeyPress` as stored, except a lit choice stored with `keepAwake` off: boot sets the deck back to dark, never `keepAwake` on, and writes one Stream Deck journal line saying so (`src/services/deckSleepCoupling.ts`). |
| `setWakeOnKeyPress({enabled, screenOff?, mode?})` | Arms or disarms the key-press wake; resolves `{enabled, screenOff, mode}`. `mode` is the deck's sleep mode, `off`, `lit` or `media`; absent, the one `enabled` and `screenOff` stand for (`lit` for enabled, `media` for `screenOff` false, else `off`). Kept lit, the media keys run natively with the screen off (« Screen off: native media and page keys »). The plugin stores `screenOff` alone (`DeckPowerOptions`), which MainActivity reads before the WebView starts: while it is false, a USB attach shows nothing over the lock screen either (`showOverLockScreenFor`). With the app paused, a key press with the screen off turns it on and brings the app forward when `showOverLockScreen` is on, unless `screenOff` is false (absent is true), as while the deck plays music with the phone asleep; `enabled` also brings the app forward over a lit screen (`DeckPowerOptions.bringAppForwardOnKeyPress`, `wakeScreenOnKeyPress`). Otherwise the screen stays as it is and the press arrives as `keyChanged` only. |
| `batteryExempt()` | Resolves `{exempt}`: whether Android exempts the app from battery optimization (`true` before Android 6, `false` when it cannot be read). Not exempt, deep Doze ignores the `keepAwake` wake lock once no foreground service of the app runs, the player's included some minutes after a pause: a deck kept lit stays lit with its keys dead until the screen is back on. Options › Sleep then shows a warning under both lit choices. |
| `requestBatteryExemption()` | Opens the system list of battery optimization exemptions, where the user picks the app, never the direct request dialog. Resolves `{alreadyExempt: true}` without opening anything when the app already is exempt, `{alreadyExempt: false, opened: true}` once the list opens; rejects when the phone has no such list. |
| `restartSessions({deviceNames?})` | Closes every open session, then opens every permitted deck that has none, including one whose session closed itself while it stayed plugged in. Cancels the pending automatic reopens and gives every deck its three attempts back. With `deviceNames` (USB paths, as `getSessionHealth` gives them), only those devices are closed, reopened and get their attempts back; the other decks are not touched. Resolves `{restarted}`, the number of decks re-attached; a deck whose close outlasts the 3 s wait is reopened as soon as that close ends, and counts in it. |
| `getSessionHealth({quietForMs?})` | Per attached Stream Deck, without any USB transfer: `{deviceName, deckId, hasPermission, open, reopening, readerAlive, writerAlive, writeFailuresInARow, controlFailuresInARow, controlPipeOk, msSinceReport, lastCloseReason, sick, sickReason}`. `sick` is the plugin's verdict (`SessionHealth`): `no_session` (permitted, no session, no automatic reopen pending), `reader_ended` / `writer_ended` (that thread ended while the session stays open), `writes_failing` / `control_failing` (two bulk writes or EP0 transfers failed in a row; a failed heartbeat is not counted, one that answers resets the count; EP0 failures count only on a session whose `controlPipeOk` is true, since a restart does not clear a pipe down since open). A deck without permission, being opened or closed, or waiting for its automatic reopen is never sick. An idle deck sends no input report, so silence alone is no sickness; with `quietForMs` above 0, an open session that heard nothing for that long is `quiet`. The app passes the length of a hide over 5 s: an interrupt-IN pipe gone quiet over a sleep looks like an idle deck, and only a restart tells them apart, while a report during the hide, as the press that woke the phone, proves the pipe. |
| `keyListenerReady()` | Call once the app's `keyChanged` handler is subscribed. Until then, and again from each page load, the plugin holds `keyChanged` (`KeyEventGate`): a launch by USB attach can read a press before the page listens. This call delivers the held events through `keyChanged` in arrival order, the last 16 at most and none older than 10 s, so a press is never delivered without its release; later events pass straight through. Resolves `{delivered, dropped}`. |
| `retryAttach()` | Opens every permitted deck that has no session, without closing any. Cancels the pending automatic reopens and gives every deck its three attempts back. Resolves `{retried}`. |
| `screenState()` | Resolves `{on, locked}`: whether the phone's screen is on now (`PowerManager.isInteractive`), and whether unlocking needs the PIN, pattern or password (`KeyguardManager.isDeviceLocked`, `true` when it cannot be read). `screenChanged` and `lockChanged` report each later change. The app dims the decks with the screen, not with the page, which is hidden as well behind another app, and keeps the gallery remote's thumbnails dark while locked. |
| `watchLock({on})` | Starts or stops polling the lock (`LockPoll`, `KeyguardManager.isDeviceLocked`) each second while the screen is on, since no broadcast tells a lock with the screen on; each poll sends its first reading, then each change and each locked reading, as `lockChanged`. The app watches the lock while the gallery remote is shown. Resolves with nothing. |

### Events

| Event | Payload |
|-------|---------|
| `deckConnected` | `{deckId, info, reason?}` |
| `deckDisconnected` | `{deckId, reason}`. `reason` is `usb_lost` (unplugged), `usb_lost:<transfer detail>` (writes kept failing), `restart_requested`, `app_destroyed`, or a reader failure (`polled_reset`, `usb_request_…`, `bulk_read_threw:…`, `polled_threw:…`): match on the prefix. Sent once per deck, when its last session closes. |
| `permissionDenied` | `{deckId, reason}`. `reason` is `permission_missing` (no grant reached a hotplug attach within 30 s), `permission_timeout` (the plugin's dialog got no answer), `permission_denied`, or an open failure. The journal writes the first three as how to grant the permission. |
| `keyChanged` | `{deckId, key, pressed, atMs, held?, handledNatively?}`: `handledNatively` marks a media, album or page key the plugin ran itself (see « Screen off: native media and page keys »), which the page never runs; `atMs` is the wall-clock time the reader saw the transition; `held` marks an event held until `keyListenerReady`. The controller drops a press delivered more than 2 s after `atMs` (`deckPressAge`), unless `held` or `handledNatively`: the WebView suspends the page about a minute after the screen goes off, and delivers the presses of that time at once when it resumes. |
| `dialRotated` | `{deckId, dial, delta, atMs}` (Plus). `atMs` as `keyChanged`'s: a turn delivered more than 2 s late does not step the volume (`deckNowPlaying`, `deckPressAge`), logged. |
| `dialPressed` | `{deckId, dial, pressed, atMs}` (Plus) |
| `lcdTouched` | `{deckId, type, x, y, xEnd?, yEnd?, atMs}` (Plus). A touch delivered more than 2 s late does not play or pause, logged. |
| `neoTouched` | `{deckId, index, pressed, atMs, handledNatively?}` (Neo): `handledNatively` marks a tap the plugin ran itself (« Screen off: native media and page keys »); the controller drops a tap delivered more than 2 s after `atMs`, as for `keyChanged`. |
| `screenChanged` | `{on, locked}` — the screen went on or off, with the lock read then (`ScreenWatch`, a receiver of `ACTION_SCREEN_ON`, `ACTION_SCREEN_OFF` and `ACTION_USER_PRESENT` registered from `load` to `handleOnDestroy`). The keyguard may lock after the screen goes off, so the app counts the screen off as locked. |
| `lockChanged` | `{locked}` — the user unlocked the phone (`ACTION_USER_PRESENT`, sent once the keyguard is gone, with the lock read then, after which the poll sends its next reading whatever it is); or, while `watchLock` polls, the lock read: the poll's first reading, then each change and each locked reading. |
| `nativeKeys` | `{active, pages}` — the plugin starts or stops running the keys itself, or turned a deck's page meanwhile; `pages` is the page each deck shows, by `deckId`. See « Screen off: native media and page keys ». |
| `writeFailed` | `{deckId, key, reason}` — a `setKeyImagesBatch` entry that failed (rejected image, failed transfer). Sent once per key and reason, until a write to that key succeeds. |
| `reattachGaveUp` | `{deckId, deviceName, attempts, reason}` — the automatic reopen failed three times, or found the USB permission missing (`permission_missing`, sent at that first finding); nothing retries it afterwards. `deckId` is `""` when no serial was read; `reason` is the last close or attach failure. The app writes it as one line in the Stream Deck journal. |

### Screen off: native media and page keys

About a minute after the screen goes off, Android's WebView suspends the
page: a key event forwarded to it waits, unrun, until the phone is
unlocked, since the keyguard keeps the activity stopped and the page
hidden with the screen on too, and every repaint driven by JS stops.
While the screen is off or the phone locked, a deck open and kept lit
through the sleep (`setWakeOnKeyPress` « lit » or « media »), the plugin
therefore runs the media keys itself (`NativeMediaRoute`): play/pause,
previous, next, volume up and down, shuffle and repeat, as the page's
`runDeckAction` runs them (`NativeMediaKeys`), on a Media3 controller of
its own bound to the player's service (`DeckPlayerBridge`); the volume
steps the music stream with Android's panel, as `adjustVolume` does. The
controller follows the service (`PlayerLink`): joined at once when it
runs, at its start otherwise, music started after the screen went off
included; a press made while it connects waits for the connection, so it
reads the player, never the empty state of no controller. The rule reads
the screen and the lock as the plugin last read them (`deviceLocked`, the
lock the page is told of), never a guess at whether the page is
suspended: such a press is forwarded with `handledNatively: true`, and
the page never runs it again. Each native press writes one logcat line, tag `StreamDeckPlugin`,
`native media press <action>: <result>`.

The page keys (`page_next`, `page_previous` wrapping, `page_go` clamped)
turn the deck's pages natively too, from every page of its layout the page
pushes ahead (`setNativeMediaKeys`, pushed whenever a face changes, the
page turned while the page runs sent alone with `setNativePage`): each key
with its faces, the media keys one per state, the keys that need the
screen with the 🌙 face of « media », an empty key black. The press turns
the page on the USB reader, so the next press reads the new page and a
media key of any page runs natively; logcat shows `native page press
<action>: page <n>`. The keys of the page shown are then written once on
the main looper, only those whose image differs from the one last written
there (`NativeKeyMap.writes`), through the session's writer queue, which
keeps the last write per key: presses faster than the writes leave one
write list, of the last page. A media key's face follows the player, or,
with no player connected, the state the page drew. Entering that state,
the plugin writes the page shown whole at once, with the faces the page
drew while the player connects, then the player's; meanwhile the page writes no key
of a deck it handed a layout (`nativeKeys`, sent at each start, stop and
page turn, and the screen off or the phone locked as the page reads
them). The plugin enforces it too (`PageWriteGate`): while it owns a
deck's keys, a `setKeyImage`, `setKeyImagesBatch` or `clearKey` write the
page sends late is dropped (`{dropped: true}`, counted in a debug line
`page key write dropped`), and so is a `setInfoBar` write; the page writes
already queued when it takes over are dropped from the writer queue, so
none lands after the native page. An unplugged deck has its layout
and its Neo touch points forgotten, as the page forgets it: plugged
again, its keys and its taps are the page's until the page hands it a
layout anew. When either ends it, the page reads the
plugin's pages (`nativeKeysState`), adopts the one each deck shows rather
than its own, and paints the deck whole.

An album key starts its album natively too, from the media tag text the
page resolved and pushed with it (`tag`), as the page's `runDeckAction`
does with its page hidden (`NativeMediaKeys.runAlbum`): to a player that
plays, the tag goes bound, the `TAG` that `tagAction` sends, its text as
it is, which the service parses, resolves against the library under its
access rules and plays with a tag's rules (the album already playing goes
on, the interrupted one keeps its position); otherwise through
`MediaKeyActivity`, as `startTagActivity` starts it, since the player's
foreground start needs a visible activity, and bound when Android has not
started it within 1.5 s (`StartWait` keeps it from playing twice); sent
so once the native route has ended, the album drops the connection it
made once the service answers. An
album the library reports missing or ambiguous has no `tag`: its press
does nothing, as on the page. logcat shows `native album press: <result>`
(`done`, `album_missing`). It also draws the Neo's info strip itself, as the page's
`renderInfoBar` does (`NeoStripView`, `NeoStripRenderer` on an Android
canvas, 248×58 rotated 180°, JPEG): the title, the album and « Track n of
N » (`strings.trackOf` of `setNativeMediaKeys`), the time left counted
down each second while the music plays, no tick without a Neo open,
black once the queue ends; the page leaves the strip to it meanwhile. The
Plus's LCD is not drawn natively. The note, gallery and library keys stay
with the page: they wait for the unlock, and a press
of theirs delivered late is dropped (`keyChanged`).

The Neo's touch points go the same way. The page hands them with its
keys (`touch` of `setNativeMediaKeys`), except while the gallery remote
or the camera stream owns the deck; with the screen off or the phone
locked and the deck kept lit, a tap on the left one plays the previous
track, on the right one the next, run natively as the media keys are
(`routeTouch`, `NativeMediaRoute.handlesTouch`, the same logcat line) and
forwarded as `neoTouched` with `handledNatively: true`. They belong to
no page: whatever page the deck shows, turned by the page or natively,
they keep their track change, and a page turn leaves them handed
(`NativeKeyMap.putTouch`, apart from the pages). A tap the page receives
late is dropped, as a key press is.

The Neo's LEDs need the page no more than that. A track change the
plugin runs, from a touch point or a key, flashes the LED of its side
(`flashNeoLed`'s flash, 0 ms with the flash setting off); while it runs
the touch points, the plugin reads from the player's queue which side's
track change leads somewhere (`NeoLedUsable`, as the page's
`neoLedUsable`) at each change of the player, and the glow follows it
(`glow`, `glowWhenUsable` of `setNeoLeds`); leaving that state, the
LEDs go back to the page's glow. None of it reads the page the deck
shows: a page turned natively (`nativePageTurned`) writes keys only, and
a Prev. or Next key flashes its side from any page. The colours of the music come from the
player's PCM through `PlaybackLevels` to the LED thread, with no page on
the way: they keep following the song with the screen off. Whether the
LEDs show at all is still the page's choice, sent as the screen goes off
(« Stays lit for music » keeps them dark, its Neo-lights variant shown).

Beside it, a try the path does not rely on: entering that state, the
plugin asks the WebView to keep its renderer at
`RENDERER_PRIORITY_IMPORTANT`, hidden too (API 26+), and logs the policy it
had; 90 s later it asks the page for a script's answer and logs once
`page alive`, or `page suspended` without an answer within 3 s.

### Automatic reopen

A session that closes itself — a reader failure (`polled_reset` after
10 s without data, `usb_request_…`, `bulk_read_threw:…`,
`polled_threw:…`) or three write failures in a row (`usb_lost:<detail>`)
— leaves its deck plugged in with no session. The plugin reopens it after
2 s, then 4 s, then 8 s: three attempts at most, each through the same
path as a hotplug attach (reservation, permission already granted, open,
registration), so it never opens a second session nor shows a dialog. The
count resets once a session has stayed registered for 60 s. After the third
failed attempt `reattachGaveUp` is sent once and nothing more is tried. A
retry that finds the deck without USB permission gives up at once: no later
retry could raise the dialog that grants it, so `reattachGaveUp` goes out
with `permission_missing` and its journal line points at the request
permission button. With `keepAwake` on, the partial wake lock stays held
while a reopen waits: the retry timer does not advance while the CPU
sleeps.

Nothing is reopened after an unplug (`usb_lost`: hotplug handles the
return), `restartSessions`, `retryAttach` or the destruction of the app;
those cancel the pending reopens. `restartSessions` and `retryAttach` give
every deck its three attempts back, a deck given up for its permission
too; `restartSessions` with `deviceNames` does so for those decks only.
After more than 5 s hidden the app calls `getSessionHealth` and restarts
only the decks reported `sick`, through `restartSessions({deviceNames})`:
a healthy session is never closed, and a deck waiting for its automatic
reopen is left to it. A deck given up that opens again by another path — the request
permission button, a hotplug attach — gets its three attempts back too.

### USB permission

Android drops a deck's USB permission when it is unplugged. A permission
request completes as soon as the permission is held, whichever path
granted it: the plugin's dialog, or the confirmation Android raises for a
device the manifest's `USB_DEVICE_ATTACHED` filter matches
(`streamdeck_devices.xml`). The plugin checks every 500 ms while a request
waits, on the attach intent and on each resume (`PermissionWaits`), so a
grant never waits for the 30 s timeout. The activity is exported, so
another app can send the same action with any extra: the plugin reads the
device through `AttachedDevice.of`, and an extra that cannot be read, or
is not a `UsbDevice`, ignores the intent instead of closing the app.

A hotplug attach shows no dialog of its own: Android already raises its
confirmation for every known deck (`UsbDeviceFilterTest` keeps the filter
equal to `DeckRegistry`), and of two dialogs at once the one left
unanswered never replies. The attach waits for that grant 30 s at most,
then sends `permissionDenied` with `permission_missing`; the attach intent,
the next resume or the request permission button opens the deck
afterwards. A deck unplugged during that wait ends it at once, without
`permissionDenied`: a deck plugged back in starts a wait of its own. The plugin's
dialog serves `requestPermission`, `requestPermissionForUsb` and the decks
found plugged in when the app starts. The attach intent reaches the
running activity (`singleTask`) and opens the deck it names, so ticking
"always open" in that confirmation brings the deck back on every later
replug without a dialog.

A confirmation cancelled or dismissed ends that wait sooner. The
confirmation takes the screen from the app; once the app holds it again,
resumed with its window focused for 1 s (`FocusSpan`), a wait started
before then fails `permission_missing` at once
(`PermissionWaits.confirmGone`), and the journal names the request
permission button. No dialog follows, on that resume or a later one: the
next comes from a new plug or that button. With the phone locked, the app
does not hold the screen while the confirmation is up, so unlocking leaves
it answerable. Nor does it while it shares the screen (split screen,
freeform windows): the confirmation can stay up in another window while the
app is focused, so the wait runs its 30 s there. Nor does the screen the
app takes by itself on a deck key press (`setWakeOnKeyPress`) count, until
its next pause: that launch can cover the confirmation of another deck,
unanswered.

Each resume opens every permitted deck that nothing holds: one whose
permission came after its attach gave up, or whose automatic reopen was
given up for its permission. A deck given up after its reopens failed
stays closed: opening it would give it three attempts again on every
resume. So does a deck whose last attach failed to open it: the grant
that completes a waiting attach also brings the attach intent and a
resume, which would repeat that failure at once. The attach intent applies the same rule to the deck it names. A
deck still without permission stays closed: its `permissionDenied` line in
the journal says how to grant it.

### Persistent identity

Decks are identified by their **USB serial number**: the string the
system read at enumeration, else the serial feature report read at
connection. It takes no control transfer, so a deck keeps its `deckId`
from one session to the next even when its control pipe fails. A deck that is plugged back in therefore
keeps its `deckId` — preferences, layouts and snapshots can safely be
indexed by that serial.

Opening a session reads the firmware report first, as a probe: 250 ms,
then one retry after 100 ms. A deck that answers neither has a control
pipe that fails every feature report until it is replugged, reopened or
not. The session opens anyway — keys and images use the other endpoints —
with `controlPipeOk: false` in its info and its usual `deckId`.
`setBrightness` and `reset` are then refused at once
rather than each costing its 1 s control timeout, except one try every
5 s with the probe's 250 ms timeout (`ControlPipe`): a deck slow to
answer right after open is not down for the whole session. The first
control request that goes through, a heartbeat included, sets
`controlPipeOk` back to true.

### Architecture

A strategy pattern. `DeckRegistry` maps `productId → DeckSpec`. One
`DeckSession` per connected deck owns its own reader thread (HID IN),
writer thread (HID OUT consuming a `WriterQueue`), and a
`DeckTransport` + `ImageEncoder` chosen from the spec. Images pushed in
quick succession for the same key are coalesced: the last one wins, the
older ones resolve their Promise with `{dropped: true}`. A session that
opens first writes one blank image page (report ID `0x02`, the rest zero),
as the Elgato reference library does: the deck drops an image the previous
session left unfinished.

### Manual tests

See `doc/streamdeck_test_matrix.md` — a checklist per physical model.

<!-- [fr] -->
---

## StreamDeckPlugin

**Fichiers :**
- Bridge TS : `src/plugins/streamDeckPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/streamdeck/`
- Filtre USB : `android/app/src/main/res/xml/streamdeck_devices.xml`

**Bibliothèque :** Android USB Host API natif (`UsbManager`, `UsbDeviceConnection`, `bulkTransfer`, `controlTransfer`).

**Modèles supportés :** Elgato Stream Deck Original v1 (`0x0060`), Mini
(`0x0063`), XL (`0x006c`), XL v2 (`0x008f`), Original v2 (`0x006d`),
MK.2 (`0x0080`), Plus (`0x0084`), Neo (`0x009a`). Vendor `0x0fd9`.

### API

| Méthode | Description |
|---------|-------------|
| `listDecks()` | Retourne tous les decks connus, chacun avec capacités (keys/dials/lcd/infobars/touchpoints). |
| `getDeckInfo({deckId})` | Détail d'un deck (model, rows/cols, keyImage, dials, lcd…). |
| `requestPermission({deckId?})` | Demande à l'OS la permission USB pour un deck ou, sans `deckId`, pour chaque Stream Deck branché (seul moyen d'atteindre un deck dont Android cache encore le numéro de série). Résout `{granted, results}` une fois que chaque appareil a son issue : `granted` n'est vrai que si tous le sont ; chaque résultat donne `deviceName`, `deckId`, `granted` et `outcome` (`already_granted` sans dialogue, `granted`, `denied`, `timeout` après 30 s, `error`). Un deck accordé qui n'est pas ouvert est ouvert et annoncé par `deckConnected`. Rejette `no_stream_deck` / `no_such_deck:<id>`. |
| `reset({deckId})` | Efface toutes les images des touches. Refusé aussitôt avec `control_pipe_down` quand `controlPipeOk` est faux, sauf un court essai toutes les 5 s. |
| `setBrightness({deckId, percent})` | Luminosité 0..100. Refusé aussitôt avec `control_pipe_down` quand `controlPipeOk` est faux, sauf un court essai toutes les 5 s. |
| `setNeoLeds({shown, idle, flash, flashMs, brightness, music, sensitivity, colours, glow, glowWhenUsable, offsetMs})` | Neo uniquement — ce que montrent les lumières des deux points tactiles, sur chaque Neo ouvert et sur chacun branché ensuite ; `idle` et `flash` sont des couleurs `[gauche, droite]` en `0xRRGGBB` (la veilleuse au repos et l'éclair), `brightness` 0..100 les atténue, `shown` faux les garde noires. `glow` est la veilleuse de chaque côté quoi qu'ait lu la page, que `glowWhenUsable` ne montre que du côté dont le changement de piste mène quelque part, lu dans la file par le plugin lui-même tant que les touches média s'exécutent en natif (« Écran éteint : touches média et de page natives »). `music` (`off`, `spectrum`, `split`, `pulse`, `level`) laisse la chanson qui joue dans le lecteur de l'app les colorer au lieu de leur veilleuse, `sensitivity` 0..100 éclairant davantage un passage doux et `colours` donnant les couleurs pleines qu'atténue `level` : le puits audio du lecteur copie son PCM dans `PlaybackLevels` (aucun microphone, aucune permission), analysé seulement tant qu'un Neo montre la musique ; `offsetMs` (0..400, 150 en son absence) est le décalage lumière / son, le temps après lequel les trames d'un tampon entendu par le tee sont dues. Un point tactile est la touche `keyCount + index` et prend le rapport de fonction `03 06 touche r v b`. Les écritures tournent sur leur propre fil, seulement pour les lumières qui changent, au plus une fois toutes les 50 ms par Neo. Résout aussitôt. |
| `flashNeoLed({index})` | Neo uniquement — fait clignoter la lumière du point tactile `index` (0 gauche, 1 droite) dans sa couleur `flash` pendant `flashMs`, à pleine intensité quelle que soit `brightness`, puis revient à sa veilleuse. Résout aussitôt. |
| `setKeyImage({deckId, key, bytes, format})` | Pousse une image. `bytes` = base64. `format = "jpeg"` pour v2+/MK.2/XL/Plus/Neo, `"png"` pour v1/Mini (Java fait BMP rotaté). Résout `{dropped: true}` si une image plus récente a été poussée pour la même touche entre-temps. |
| `setKeyImagesBatch({deckId, format, entries})` | Met en file chaque `{key, bytes}` de `entries` sans promesse par touche, pour le flux caméra. Résout `{queued, dropped}` une fois décodés et mis en file, pas à la fin de l'USB. Une entrée qui échoue ensuite part en `writeFailed`. |
| `clearKey({deckId, key})` | Peint la touche en noir à sa taille native → touche éteinte. |
| `clearAllKeys({deckId})` | Identique à `reset`. |
| `setLcdImage({deckId, bytes})` | Plus uniquement — JPEG plein 800×100. |
| `setLcdRegion({deckId, x, y, w, h, bytes})` | Plus uniquement — JPEG région partielle. |
| `setInfoBar({deckId, index, bytes})` | Neo uniquement — JPEG 248×58 sur l'écran d'info. Le Neo n'a qu'un seul écran ; `index` doit être 0 (forward-compat pour de futurs modèles). L'écran est monté comme les touches : envoyer l'image tournée de 180°. |
| `setNativeMediaKeys({deckId, pages, page, blank?, strings?, touch?})` | Toutes les pages de la disposition que le deck montre, pour l'écran éteint (`NativeKeyMap`, 10 pages au plus) : `pages[i].keys` vaut `[{key, action, faces, page?, now?, tag?}]`, touches vides omises ; `faces` porte une image par état que la touche peut montrer (`playing`/`paused`, `on`/`off`, `off`/`all`/`one`, sinon `default`) au format de `setKeyImage` ; `page` est la page d'une touche `page_go`, `now` l'état que montre une touche aléatoire ou répéter, utilisé tant que le plugin n'a pas de lecteur, `tag` le texte du tag média d'une touche d'album, absent pour un album que la bibliothèque dit manquant ou ambigu. `blank` est l'image d'une touche vide, `page` la page que le deck montre : tant que le plugin exécute les touches, il garde sa propre page. Remplace la disposition du deck ; un `pages` vide l'oublie. `strings.trackOf`, « Piste {index} sur {count} » dans la langue de l'app, est ce que montre la bande du Neo dessinée en natif. `touch` vrai cède aussi les points tactiles du Neo (piste précédente et suivante) ; un deck sans points tactiles l'ignore. Voir « Écran éteint : touches média et de page natives ». Résout `{keys, pages, page}` (`page` -1 une fois oubliée). |
| `setNativePage({deckId, page})` | La page que le deck montre, telle que l'app la tourne pendant qu'elle tourne ; ignorée tant que le plugin exécute les touches. Résout `{page}`, la page que le deck montre, -1 sans disposition. |
| `nativeKeysState()` | Résout `{active, pages}` : si le plugin exécute les touches maintenant, et la page que chaque deck montre, par `deckId`, comme les rapporte `nativeKeys`. |
| `getPowerOptions()` | Résout `{showOverLockScreen, keepAwake}`, tous deux `false` tant que l'utilisateur ne les active pas. |
| `setPowerOptions({showOverLockScreen?, keepAwake?})` | Enregistre les champs donnés, laisse les autres ; résout avec les deux. `keepAwake` — un wake lock partiel et un battement USB de 700 ms tant qu'un deck est ouvert, le wake lock aussi tant qu'un deck fermé de lui-même attend sa réouverture — s'applique tout de suite aux decks ouverts. `showOverLockScreen` permet à un lancement causé par le deck (un branchement USB, ou une relance par une touche) d'afficher l'app par-dessus l'écran de verrouillage, sauf tant que `screenOff` de `setWakeOnKeyPress` est faux, et c'est la seule façon pour une touche du deck d'allumer l'écran. L'app lie `keepAwake` au choix du deck pour la veille du téléphone dans la section Mise en veille (éteint, allumé avec toutes ses touches, allumé pour la musique, allumé pour la musique avec les lumières du Neo), qui arme `setWakeOnKeyPress` : chaque choix allumé a besoin de `keepAwake` et le coche d'abord, et restent comme avant si `keepAwake` reste désactivé ; décocher `keepAwake` remet d'abord le deck sur éteint. Le démarrage de l'app arme `setWakeOnKeyPress` comme enregistré, sauf un choix allumé enregistré avec `keepAwake` désactivé : le démarrage remet le deck sur éteint, sans jamais cocher `keepAwake`, et l'écrit sur une ligne du journal du Stream Deck (`src/services/deckSleepCoupling.ts`). |
| `setWakeOnKeyPress({enabled, screenOff?, mode?})` | Arme ou désarme le réveil par touche ; résout `{enabled, screenOff, mode}`. `mode` est le mode de veille du deck, `off`, `lit` ou `media` ; absent, celui que représentent `enabled` et `screenOff` (`lit` pour enabled, `media` pour `screenOff` faux, sinon `off`). Gardé allumé, les touches média s'exécutent en natif écran éteint (« Écran éteint : touches média et de page natives »). Le plugin n'enregistre que `screenOff` (`DeckPowerOptions`), que MainActivity lit avant le démarrage de la WebView : tant qu'il est faux, un branchement USB n'affiche rien non plus par-dessus l'écran de verrouillage (`showOverLockScreenFor`). L'app en pause, une touche pressée écran éteint allume l'écran et ramène l'app au premier plan quand `showOverLockScreen` est activé, sauf si `screenOff` est faux (absent vaut vrai), comme pendant que le deck joue la musique téléphone en veille ; `enabled` ramène aussi l'app par-dessus un écran allumé (`DeckPowerOptions.bringAppForwardOnKeyPress`, `wakeScreenOnKeyPress`). Sinon l'écran reste tel quel et la touche n'arrive qu'en `keyChanged`. |
| `batteryExempt()` | Résout `{exempt}` : si Android dispense l'app de l'optimisation de la batterie (`true` avant Android 6, `false` quand l'état est illisible). Sans dispense, le Doze profond ignore le verrou de veille de `keepAwake` dès qu'aucun service au premier plan de l'app ne tourne, celui du lecteur compris quelques minutes après une pause : un deck gardé allumé reste allumé, ses touches sans effet jusqu'au retour de l'écran. Options › Mise en veille affiche alors un avertissement sous les deux choix allumés. |
| `requestBatteryExemption()` | Ouvre la liste du système des dispenses d'optimisation de la batterie, où l'utilisateur choisit l'app, jamais la boîte de demande directe. Résout `{alreadyExempt: true}` sans rien ouvrir quand l'app est déjà dispensée, `{alreadyExempt: false, opened: true}` une fois la liste ouverte ; rejette quand le téléphone n'a pas cette liste. |
| `restartSessions({deviceNames?})` | Ferme toutes les sessions ouvertes, puis ouvre chaque deck permis qui n'en a pas, y compris celui dont la session s'est fermée d'elle-même alors qu'il restait branché. Annule les réouvertures automatiques en attente et rend à chaque deck ses trois essais. Avec `deviceNames` (chemins USB, tels que `getSessionHealth` les donne), seuls ces appareils sont fermés, rouverts et retrouvent leurs essais ; les autres decks ne sont pas touchés. Résout `{restarted}`, le nombre de decks rattachés ; un deck dont la fermeture dépasse l'attente de 3 s est rouvert dès qu'elle se termine, et y compte. |
| `getSessionHealth({quietForMs?})` | Pour chaque Stream Deck branché, sans aucun transfert USB : `{deviceName, deckId, hasPermission, open, reopening, readerAlive, writerAlive, writeFailuresInARow, controlFailuresInARow, controlPipeOk, msSinceReport, lastCloseReason, sick, sickReason}`. `sick` est le verdict du plugin (`SessionHealth`) : `no_session` (permis, sans session, aucune réouverture automatique en attente), `reader_ended` / `writer_ended` (ce fil a pris fin alors que la session reste ouverte), `writes_failing` / `control_failing` (deux écritures bulk ou transferts EP0 ratés de suite ; un battement raté ne compte pas, un battement qui répond remet le compte à zéro ; les échecs EP0 ne comptent que sur une session dont `controlPipeOk` est vrai, puisqu'un redémarrage ne rétablit pas un canal tombé dès l'ouverture). Un deck sans permission, en cours d'ouverture ou de fermeture, ou qui attend sa réouverture automatique n'est jamais malade. Un deck inactif n'envoie aucun rapport d'entrée : le silence seul n'est pas une maladie ; avec `quietForMs` au-dessus de 0, une session ouverte qui n'a rien reçu depuis au moins ce temps est `quiet`. L'app passe la durée d'un masquage de plus de 5 s : un canal interrupt-IN devenu muet pendant une veille ressemble à un deck inactif, et seul un redémarrage les distingue, alors qu'un rapport pendant le masquage, comme la touche qui a réveillé le téléphone, prouve le canal. |
| `keyListenerReady()` | À appeler une fois le gestionnaire `keyChanged` de l'app abonné. Jusque-là, et de nouveau à chaque chargement de page, le plugin retient `keyChanged` (`KeyEventGate`) : un lancement par branchement USB peut lire une touche avant que la page n'écoute. Cet appel livre les événements retenus par `keyChanged` dans leur ordre d'arrivée, 16 au plus et aucun de plus de 10 s, si bien qu'une pression n'est jamais livrée sans son relâchement ; les suivants passent directement. Résout `{delivered, dropped}`. |
| `retryAttach()` | Ouvre chaque deck permis qui n'a pas de session, sans en fermer aucune. Annule les réouvertures automatiques en attente et rend à chaque deck ses trois essais. Résout `{retried}`. |
| `screenState()` | Résout `{on, locked}` : si l'écran du téléphone est allumé en ce moment (`PowerManager.isInteractive`), et si le déverrouiller demande le NIP, le schéma ou le mot de passe (`KeyguardManager.isDeviceLocked`, `true` s'il ne peut être lu). `screenChanged` et `lockChanged` rapportent chaque changement suivant. L'app éteint les decks avec l'écran, non avec la page, masquée aussi derrière une autre application, et garde noires les miniatures de la télécommande de galerie tant que le téléphone est verrouillé. |
| `watchLock({on})` | Démarre ou arrête la lecture du verrouillage (`LockPoll`, `KeyguardManager.isDeviceLocked`) chaque seconde tant que l'écran est allumé, puisqu'aucune diffusion ne signale un verrouillage écran allumé ; chaque lecture suivie envoie sa première lecture, puis chaque changement et chaque lecture verrouillée, en `lockChanged`. L'app suit le verrouillage tant que la télécommande de galerie est affichée. Ne résout rien. |

### Events

| Event | Payload |
|-------|---------|
| `deckConnected` | `{deckId, info, reason?}` |
| `deckDisconnected` | `{deckId, reason}`. `reason` vaut `usb_lost` (débranché), `usb_lost:<détail du transfert>` (les écritures échouaient de suite), `restart_requested`, `app_destroyed`, ou un échec du lecteur (`polled_reset`, `usb_request_…`, `bulk_read_threw:…`, `polled_threw:…`) : comparer le préfixe. Envoyé une fois par deck, quand sa dernière session se ferme. |
| `permissionDenied` | `{deckId, reason}`. `reason` vaut `permission_missing` (aucun accord n'a atteint un branchement en 30 s), `permission_timeout` (le dialogue du plugin est resté sans réponse), `permission_denied`, ou un échec d'ouverture. Le journal écrit les trois premiers comme la façon d'accorder la permission. |
| `keyChanged` | `{deckId, key, pressed, atMs, held?, handledNatively?}` : `handledNatively` marque une touche média, d'album ou de page que le plugin a exécutée lui-même (voir « Écran éteint : touches média et de page natives »), que la page n'exécute jamais ; `atMs` est l'heure murale à laquelle le lecteur a vu la transition ; `held` marque un événement retenu jusqu'à `keyListenerReady`. Le contrôleur écarte une pression livrée plus de 2 s après `atMs` (`deckPressAge`), sauf `held` ou `handledNatively` : la WebView suspend la page environ une minute après l'extinction de l'écran, et livre d'un coup les pressions de ce temps à sa reprise. |
| `dialRotated` | `{deckId, dial, delta, atMs}` (Plus). `atMs` comme celui de `keyChanged` : un cran livré plus de 2 s en retard ne change pas le volume (`deckNowPlaying`, `deckPressAge`), journalisé. |
| `dialPressed` | `{deckId, dial, pressed, atMs}` (Plus) |
| `lcdTouched` | `{deckId, type, x, y, xEnd?, yEnd?, atMs}` (Plus). Un toucher livré plus de 2 s en retard ne lance ni ne met en pause, journalisé. |
| `neoTouched` | `{deckId, index, pressed, atMs, handledNatively?}` (Neo) : `handledNatively` marque un toucher que le plugin a exécuté lui-même (« Écran éteint : touches média et de page natives ») ; le contrôleur écarte un toucher livré plus de 2 s après `atMs`, comme pour `keyChanged`. |
| `screenChanged` | `{on, locked}` — l'écran s'est allumé ou éteint, avec le verrouillage lu à ce moment (`ScreenWatch`, un récepteur de `ACTION_SCREEN_ON`, `ACTION_SCREEN_OFF` et `ACTION_USER_PRESENT` inscrit de `load` à `handleOnDestroy`). Le verrou peut se fermer après l'extinction de l'écran : l'app compte l'écran éteint pour verrouillé. |
| `lockChanged` | `{locked}` — l'utilisateur a déverrouillé le téléphone (`ACTION_USER_PRESENT`, envoyé une fois l'écran de verrouillage levé, avec le verrouillage lu à ce moment, après quoi la lecture suivie envoie sa lecture suivante quelle qu'elle soit) ; ou, pendant que `watchLock` lit le verrouillage, la lecture : la première, puis chaque changement et chaque lecture verrouillée. |
| `nativeKeys` | `{active, pages}` — le plugin commence ou cesse d'exécuter lui-même les touches, ou a tourné la page d'un deck entre-temps ; `pages` est la page que chaque deck montre, par `deckId`. Voir « Écran éteint : touches média et de page natives ». |
| `writeFailed` | `{deckId, key, reason}` — une entrée de `setKeyImagesBatch` en échec (image refusée, transfert en échec). Envoyé une fois par touche et raison, jusqu'à ce qu'une écriture sur cette touche réussisse. |
| `reattachGaveUp` | `{deckId, deviceName, attempts, reason}` — la réouverture automatique a échoué trois fois, ou a trouvé la permission USB absente (`permission_missing`, envoyé dès ce constat) ; plus rien ne la retente. `deckId` vaut `""` si aucun numéro de série n'a été lu ; `reason` est le dernier échec de fermeture ou d'attachement. L'app l'écrit en une ligne dans le journal du Stream Deck. |

### Écran éteint : touches média et de page natives

Environ une minute après l'extinction de l'écran, la WebView d'Android
suspend la page : un événement de touche qui lui est transmis attend, non
exécuté, jusqu'au déverrouillage, puisque l'écran de verrouillage garde
l'activité arrêtée et la page cachée écran allumé aussi, et tout
rafraîchissement mené par le JS s'arrête. Tant que l'écran est éteint ou
le téléphone verrouillé, un deck ouvert et gardé allumé pendant la veille
(`setWakeOnKeyPress` « lit » ou « media »), le plugin exécute donc
lui-même les touches média (`NativeMediaRoute`) : lecture/pause,
précédente, suivante, volume haut et bas, aléatoire et répéter, comme les
exécute `runDeckAction` de la page (`NativeMediaKeys`), sur un contrôleur
Media3 à lui, lié au service du lecteur (`DeckPlayerBridge`) ; le volume
fait un pas du flux musique avec le panneau d'Android, comme
`adjustVolume`. Le contrôleur suit le service (`PlayerLink`) : rejoint
aussitôt s'il tourne, à son démarrage sinon, musique lancée après
l'extinction de l'écran comprise ; une pression faite pendant la
connexion l'attend, et lit donc le lecteur, jamais l'état vide d'aucun
contrôleur. La règle lit l'écran et le verrou tels que le plugin les a lus
en dernier (`deviceLocked`, le verrou dont la page est informée), jamais
une supposition sur la suspension de la page : une telle pression est
transmise avec `handledNatively: true`, et la page ne l'exécute jamais une
seconde fois. Chaque pression native écrit une ligne logcat, étiquette
`StreamDeckPlugin`, `native media press <action>: <result>`.

Les touches de page (`page_next`, `page_previous` qui bouclent, `page_go`
borné) tournent aussi les pages du deck en natif, d'après toutes les pages
de sa disposition que la page pousse d'avance (`setNativeMediaKeys`, poussé
à chaque changement d'une face, la page tournée pendant que la page tourne
envoyée seule par `setNativePage`) : chaque touche avec ses faces, une par
état pour les touches média, celles qui ont besoin de l'écran avec la face
🌙 de « media », une touche vide noire. La pression tourne la page sur le
lecteur USB, si bien que la pression suivante lit la nouvelle page et
qu'une touche média de n'importe quelle page s'exécute en natif ; logcat
montre `native page press <action>: page <n>`. Les touches de la page
montrée sont ensuite écrites une fois sur le fil principal, seulement
celles dont l'image diffère de la dernière écrite (`NativeKeyMap.writes`),
par la file d'écriture de la session, qui garde la dernière écriture par
touche : des pressions plus rapides que les écritures laissent une seule
liste d'écritures, celle de la dernière page. La face d'une touche média
suit le lecteur, ou, sans lecteur connecté, l'état que la page a dessiné.
En entrant dans cet état, le plugin écrit la page montrée en entier tout
de suite, avec les faces que la page a dessinées pendant que le lecteur se
connecte, puis celles du lecteur ; pendant ce temps la page n'écrit aucune touche d'un deck dont elle a
remis la disposition (`nativeKeys`, envoyé à chaque début, fin et page
tournée, et l'écran éteint ou le téléphone verrouillé tels que la page
les lit). Le plugin l'impose aussi (`PageWriteGate`) : tant qu'il tient
les touches d'un deck, une écriture `setKeyImage`, `setKeyImagesBatch` ou
`clearKey` que la page envoie en retard est écartée (`{dropped: true}`,
comptée dans une ligne de débogage `page key write dropped`), de même
qu'une écriture `setInfoBar` ; les écritures de la page déjà en file à la
prise de relais sont retirées de la file d'écriture, si bien qu'aucune
n'arrive après la page native. Un deck débranché voit sa disposition
et ses points tactiles du Neo oubliés, comme la page l'oublie :
rebranché, ses touches et ses touchers sont à la page jusqu'à ce
qu'elle lui remette une disposition. Quand l'un ou l'autre y met fin, la page
relit les pages du plugin (`nativeKeysState`), adopte celle que chaque
deck montre plutôt que la sienne, et peint le deck en entier.

Une touche d'album lance aussi son album en natif, d'après le texte du tag
média que la page a résolu et poussé avec elle (`tag`), comme le fait
`runDeckAction` de la page quand elle est cachée (`NativeMediaKeys.runAlbum`) :
à un lecteur qui joue, le tag part lié, le `TAG` qu'envoie `tagAction`, son
texte tel quel, que le service analyse, résout dans la bibliothèque selon
ses règles d'accès et joue avec les règles d'un tag (l'album déjà en cours
continue, celui interrompu garde sa position) ; sinon par
`MediaKeyActivity`, comme la lance `startTagActivity`, puisque le démarrage
au premier plan du lecteur exige une activité visible, et lié quand
Android ne l'a pas lancée en 1,5 s (`StartWait` l'empêche de jouer deux
fois) ; envoyé ainsi une fois la voie native terminée, l'album lâche la
connexion qu'il a ouverte dès que le service répond. Un album que la bibliothèque dit manquant ou ambigu n'a pas de
`tag` : son appui ne fait rien, comme sur la page. logcat montre `native
album press: <result>` (`done`, `album_missing`). Il dessine aussi lui-même la bande d'info du Neo, comme `renderInfoBar` de la
page (`NeoStripView`, `NeoStripRenderer` sur un canevas Android, 248×58
tournée de 180°, JPEG) : le titre, l'album et « Piste n sur N »
(`strings.trackOf` de `setNativeMediaKeys`), le temps restant décompté
chaque seconde pendant la lecture, sans décompte sans Neo ouvert, noire
une fois la file finie ; la page lui laisse la bande pendant ce temps.
L'écran du Plus n'est pas dessiné en natif. Les touches de notes, de
galerie et de bibliothèque restent à la page : elles
attendent le déverrouillage, et une pression livrée en retard est écartée
(`keyChanged`).

Les points tactiles du Neo suivent le même chemin. La page les cède avec
ses touches (`touch` de `setNativeMediaKeys`), sauf tant que la
télécommande de galerie ou la diffusion de la caméra occupe le deck ;
écran éteint ou téléphone verrouillé et deck gardé allumé, toucher le
gauche joue la piste précédente, le droit la suivante, exécutés en natif
comme les touches média (`routeTouch`, `NativeMediaRoute.handlesTouch`, la
même ligne logcat) et transmis en `neoTouched` avec
`handledNatively: true`. Ils n'appartiennent à aucune page : quelle que
soit la page que montre le deck, tournée par la page ou en natif, ils
gardent leur changement de piste, et une page tournée les laisse cédés
(`NativeKeyMap.putTouch`, à part des pages). Un toucher que la page
reçoit en retard est écarté, comme une pression de touche.

Les lumières du Neo n'ont pas davantage besoin de la page. Un changement
de piste que le plugin exécute, d'un point tactile ou d'une touche, fait
clignoter la lumière de son côté (l'éclair de `flashNeoLed`, 0 ms quand
le réglage de l'éclair est décoché) ; tant qu'il exécute les points
tactiles, le plugin lit dans la file du lecteur de quel côté le
changement de piste mène quelque part (`NeoLedUsable`, comme
`neoLedUsable` de la page) à chaque changement du lecteur, et la
veilleuse le suit (`glow`, `glowWhenUsable` de `setNeoLeds`) ; en
sortant de cet état, les lumières reprennent la veilleuse de la page.
Rien de tout cela ne lit la page que montre le deck : une page tournée
en natif (`nativePageTurned`) n'écrit que des touches, et une touche
Préc. ou Suiv. fait clignoter son côté depuis n'importe quelle page.
Les couleurs de la musique vont du PCM du lecteur au fil des lumières
par `PlaybackLevels`, sans page sur le chemin : elles continuent de
suivre la chanson écran éteint. Que les lumières s'affichent reste le
choix de la page, envoyé à l'extinction de l'écran (« Reste allumé pour
la musique » les garde éteintes, sa variante avec les lumières du Neo
les montre).

À côté, un essai sur lequel le chemin ne compte pas : en entrant dans cet
état, le plugin demande à la WebView de garder son moteur de rendu en
`RENDERER_PRIORITY_IMPORTANT`, cachée aussi (API 26+), et journalise la
politique qu'il avait ; 90 s plus tard, il demande à la page la réponse
d'un script et journalise une fois `page alive`, ou `page suspended` sans
réponse en 3 s.

### Réouverture automatique

Une session qui se ferme d'elle-même — un échec du lecteur (`polled_reset`
après 10 s sans données, `usb_request_…`, `bulk_read_threw:…`,
`polled_threw:…`) ou trois écritures en échec de suite
(`usb_lost:<détail>`) — laisse son deck branché sans session. Le plugin le
rouvre après 2 s, puis 4 s, puis 8 s : trois essais au plus, chacun par le
même chemin qu'un branchement (réservation, permission déjà accordée,
ouverture, enregistrement), sans jamais ouvrir une deuxième session ni
afficher de dialogue. Le compte revient à zéro dès qu'une session est
restée enregistrée 60 s. Après le troisième essai raté, `reattachGaveUp`
part une fois et plus rien n'est tenté. Un essai qui trouve le deck sans
permission USB abandonne aussitôt : aucun essai suivant ne pourrait ouvrir
le dialogue qui l'accorde, donc `reattachGaveUp` part avec
`permission_missing` et sa ligne au journal renvoie au bouton de demande
de permission. Avec `keepAwake`, le
wake lock partiel reste tenu pendant qu'une réouverture attend : la
minuterie de reprise n'avance pas quand le CPU dort.

Rien n'est rouvert après un débranchement (`usb_lost` : le hotplug gère
le retour), `restartSessions`, `retryAttach` ou la destruction de l'app ;
ceux-ci annulent les réouvertures en attente. `restartSessions` et
`retryAttach` rendent à chaque deck ses trois essais, même à un deck
abandonné faute de permission ; `restartSessions` avec `deviceNames` ne
le fait que pour ces decks. Après plus de 5 s masquée, l'app appelle
`getSessionHealth` et ne redémarre que les decks déclarés `sick`, via
`restartSessions({deviceNames})` : une session saine n'est jamais
fermée, et un deck qui attend sa réouverture automatique lui est laissé. Un deck abandonné qui s'ouvre de nouveau
par un autre chemin — le bouton de demande de permission, un branchement —
retrouve lui aussi ses trois essais.

### Permission USB

Android retire la permission USB d'un deck quand on le débranche. Une
demande de permission se termine dès que la permission est acquise, quel
que soit le chemin qui l'a accordée : le dialogue du plugin, ou la
confirmation qu'Android affiche pour un appareil que le filtre
`USB_DEVICE_ATTACHED` du manifeste reconnaît (`streamdeck_devices.xml`).
Le plugin vérifie toutes les 500 ms tant qu'une demande attend, à
l'intent de branchement et à chaque retour au premier plan
(`PermissionWaits`) : un accord n'attend jamais le délai de 30 s.
L'activité est exportée : une autre application peut envoyer la même
action avec n'importe quel extra. Le plugin lit l'appareil par
`AttachedDevice.of`, et un extra illisible, ou qui n'est pas un
`UsbDevice`, fait ignorer l'intent au lieu de fermer l'application.

Un branchement n'affiche aucun dialogue du plugin : Android affiche déjà
sa confirmation pour chaque deck connu (`UsbDeviceFilterTest` garde le
filtre égal à `DeckRegistry`), et de deux dialogues simultanés celui qui
reste sans réponse ne répond jamais. Le branchement attend cet accord
30 s au plus, puis envoie `permissionDenied` avec `permission_missing` ;
l'intent de branchement, le retour suivant au premier plan ou le bouton de
demande de permission ouvre ensuite le deck. Un deck débranché pendant
cette attente y met fin aussitôt, sans `permissionDenied` : un deck
rebranché commence une attente à lui. Le dialogue du plugin sert `requestPermission`,
`requestPermissionForUsb` et les decks trouvés branchés au démarrage de
l'app. L'intent
de branchement atteint l'activité en cours (`singleTask`) et ouvre le deck
qu'il nomme : cocher « toujours ouvrir » dans cette confirmation ramène le
deck à chaque rebranchement, sans dialogue.

Une confirmation annulée ou écartée termine cette attente plus tôt. La
confirmation prend l'écran à l'app ; dès que l'app le reprend, au premier
plan avec le focus de sa fenêtre pendant 1 s (`FocusSpan`), une attente
commencée avant échoue aussitôt `permission_missing`
(`PermissionWaits.confirmGone`), et le journal nomme le bouton de demande
de permission. Aucun dialogue ne suit, à ce retour ni aux suivants : le
prochain vient d'un nouveau branchement ou de ce bouton. Téléphone
verrouillé, l'app ne tient pas l'écran tant que la confirmation est
affichée : déverrouiller la laisse donc en état de répondre. Elle ne le
tient pas non plus quand elle le partage (écran partagé, fenêtres libres) :
la confirmation peut rester affichée dans une autre fenêtre pendant que
l'app a le focus, si bien que l'attente y court ses 30 s. L'écran que
l'app prend d'elle-même sur un appui de touche (`setWakeOnKeyPress`) ne
compte pas non plus, jusqu'à sa prochaine pause : ce lancement peut couvrir
la confirmation d'un autre deck, sans réponse.

Chaque retour au premier plan ouvre tout deck permis que rien ne tient :
celui dont la permission est arrivée après l'abandon de son branchement,
ou dont la réouverture automatique a été abandonnée faute de permission.
Un deck abandonné après l'échec de ses réouvertures reste fermé : l'ouvrir
lui rendrait trois essais à chaque retour. De même pour un deck dont le
dernier branchement a échoué à l'ouvrir : l'accord qui termine un
branchement en attente amène aussi l'intent de branchement et un retour,
qui répéteraient aussitôt cet échec. L'intent de branchement suit la
même règle pour le deck qu'il nomme. Un deck toujours sans permission
reste fermé : sa ligne `permissionDenied` au journal dit comment
l'accorder.

### Identité persistante

Les decks sont identifiés par leur **numéro de série USB** : la chaîne
que le système a lue à l'énumération, sinon le feature report de série
lu à la connexion. Il ne coûte aucun transfert de contrôle : un deck garde
son `deckId` d'une session à l'autre même quand son canal de contrôle
échoue. Un deck rebranché conserve donc son
`deckId` — les préférences/layouts/snapshots peuvent être indexés par
ce serial sans risque.

L'ouverture d'une session lit d'abord le rapport firmware, comme sonde :
250 ms, puis un nouvel essai après 100 ms. Un deck qui ne répond à aucun
a un canal de contrôle qui rate tout feature report jusqu'à son
rebranchement, rouvert ou non. La session s'ouvre quand même — touches et
images passent par les autres points d'accès — avec `controlPipeOk: false`
dans ses infos et son `deckId` habituel. `setBrightness` et `reset` sont alors refusés aussitôt plutôt
que de coûter chacun son délai de contrôle de 1 s, sauf un essai toutes
les 5 s avec le délai de 250 ms de la sonde (`ControlPipe`) : un deck lent
à répondre juste après l'ouverture n'est pas coupé pour toute la session.
La première requête de contrôle qui passe, battement compris, remet
`controlPipeOk` à vrai.

### Architecture

Pattern strategy. `DeckRegistry` mappe `productId → DeckSpec`. Une
`DeckSession` par deck connecté possède son propre thread reader (HID
IN), thread writer (HID OUT consommant `WriterQueue`), et un
`DeckTransport` + `ImageEncoder` choisis selon la spec. Les images
poussées rapidement pour la même touche sont coalescées : la dernière
gagne, les plus anciennes résolvent leur Promise avec `{dropped: true}`. Une session qui
s'ouvre écrit d'abord une page d'image vierge (report ID `0x02`, le reste à
zéro), comme la bibliothèque de référence d'Elgato : le deck abandonne une
image que la session précédente a laissée inachevée.

### Tests manuels

Voir `doc/streamdeck_test_matrix.md` — checklist par modèle physique.

<!-- [en] -->

## SmsGatewayPlugin

**Files:**
- TS bridge: `src/plugins/smsGatewayPlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/SmsGatewayPlugin.java`
- Service: `SmsGatewayService.java` — a foreground service of type `specialUse`
- Receivers: `SmsResultReceiver.java`, `SmsInboundReceiver.java`, `SmsBootReceiver.java`
- Persistent queue: `SmsOutbox.java` (SQLite `erplibre_sms.db`)
- Settings and counters: `SmsGatewayConfig.java` (SharedPreferences)
- Transport to Odoo: `OdooReporter.java`
- Pure, testable logic: `src/utils/smsGatewayUtils.ts`
- Screen: `src/components/options/sms_gateway/` — route `/options/sms_gateway`

**Registration name:** `SmsGateway`, not `SmsGatewayPlugin`.

Turns the phone into the outgoing SMS channel of a remote Odoo server. The
phone POLLS Odoo over outgoing HTTPS, sends through its own SIM and reports
each acknowledgement. The server never reaches the phone, so a dynamic
address and a carrier NAT change nothing and no public URL is exposed. Three
routes carry everything, and they do not bear the module's name because the
module was renamed and the protocol was not: `/erplibre_sms/poll` asks for
work and doubles as the sign of life, `/erplibre_sms/report` returns the
acknowledgements, `/erplibre_sms/inbound` hands over a received message.

Every body is signed in HMAC-SHA256 under the `X-Erplibre-Signature` header.

### API

| Method | Description |
|--------|-------------|
| `getCapabilities()` | Permissions, SIM state, the SIM cards, Android version, the system's segment limit, whether the app is the default SMS handler. |
| `requestSmsPermissions()` | Asks for `SEND_SMS` and `RECEIVE_SMS` at runtime. |
| `configure(options)` | Stores the Odoo URL, the HMAC secret, the device identifier, and optionally the SIM, whether the journal keeps bodies, whether plain HTTP to a private address is tolerated, and the demonstration call audio. **Refuses a non-HTTPS URL**, except a loopback address, an emulator host, or a private address when `allowPlainLan` is set. |
| `startGateway()` / `stopGateway()` | Starts or stops the service. Refuses to start without permission or without a configuration. |
| `getStatus()` | Service running, connected, queue, spooled reports, segments in the last minute, last error. |
| `kick()` | Forces one loop turn after a reconfiguration. |
| `clearLastError()` | Clears the displayed error. |
| `requestDialerRole()` / `releaseDialerRole()` | Opens the system dialog offering the dialer role, or gives it back. |
| `journalEntries(query)` / `clearJournal()` | Reads or empties the local journal. |
| `requestBatteryExemption()` / `requestExactAlarms()` | Opens the system screens the pacing depends on. |

The screen never reads back what is stored: the three fields start empty at
every mount, and the plugin exposes no getter for them.

### Three design points to know before touching it

**The acknowledgement intent's action is FIXED.** An `IntentFilter` matches by
exact string equality: an action built per job (`…SMS_SENT/<job>/<index>`)
would match no filter, and **every acknowledgement would be lost**. Odoo would
conclude failure for messages that did leave, then republish — false alarms
and systematic duplicates. What makes each `PendingIntent` distinct is a
PERSISTED request code (`SmsGatewayConfig.nextRequestCode()`), which
`filterEquals` ignores. An in-memory counter would restart at 1 after a
reboot and mix up the statuses of different recipients.

**The queue is persistent, and a report is re-signed at each attempt.** A job
is written to SQLite before anything is attempted, so the death of the process
loses nothing. The envelope's timestamp and nonce are set just before each
send and not when the report is queued: the server accepts a signature only
within a few minutes, so a report queued during an outage would otherwise
become permanently unacceptable and block every valid report behind it. A
duplicate stays impossible because each event carries a sequence number that
the server orders.

**The service type is `specialUse`, not `dataSync`.** Android 15 caps
`dataSync` at six hours per twenty-four, which no permanent alert channel
fits. The application is not distributed through Google Play, so the
justification Play would demand does not apply.

### Android's rate limit

Checked in the AOSP sources (`SmsUsageMonitor.java`, tags
`android-15.0.0_r36` and `android-16.0.0_r3`): `DEFAULT_SMS_MAX_COUNT = 30`
over `DEFAULT_SMS_CHECK_PERIOD = 60000` ms, counted **per package** and **in
segments**. Past that, the system raises a confirmation dialog — on a phone
nobody is watching, that means nothing leaves.

The service therefore spreads itself under the limit, with a minimum interval
of 2.5 s and a default budget of 24 segments per minute. The consequence to
announce: **40 recipients take about 100 seconds in GSM-7, and more than three
minutes in UCS-2.** A single lowercase `ç` is enough to push a message into
UCS-2: it is not in the GSM 03.38 alphabet, while the uppercase `Ç` is.

### Permissions added to the manifest

`SEND_SMS`, `RECEIVE_SMS`, `BROADCAST_SMS`, `READ_PHONE_STATE` (optional, to
name the SIM cards), `RECEIVE_BOOT_COMPLETED`, `FOREGROUND_SERVICE`,
`FOREGROUND_SERVICE_SPECIAL_USE` and `FOREGROUND_SERVICE_DATA_SYNC`.

The manifest sets `android:allowBackup="false"`: the HMAC secret and the
pending numbers never leave the device through an Android backup.

### Server prerequisites

The Odoo module `erplibre_mobile_gateway` must be installed, a gateway record
declared with the same device identifier, and the HMAC secret present in the
ENVIRONMENT of the Odoo process — never in the database, which travels in
every backup.

## NfcPlugin

**Files:**
- TS bridge: `src/plugins/nfcPlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/nfc/NfcPlugin.java`
- Chip identification: `NfcChipGuess.java`; launch filtering: `NfcLaunchGuard.java`;
  state of the card alias: `NfcCardAlias.java`; bounded vCard reads and share
  checks: `NfcVCardShare.java`
- Pure, testable logic: `src/services/nfc/` (NDEF encoding, vCard, templates)
- Screens: Options › NFC

**Registration name:** `NfcPlugin`.

Reads and writes NFC cards (NDEF) while the app is in front.

### API

| Method | Description |
|--------|-------------|
| `getStatus()` | `{ supported, enabled }`: an NFC adapter exists / it is switched on. |
| `openSettings()` | Opens the system NFC settings, or the wireless settings where that screen is missing; rejects `no_settings` when neither exists. |
| `startSession()` | Turns reader mode on; rejects `nfc_unsupported` without an adapter. |
| `stopSession()` | Turns reader mode off and disarms. |
| `armWrite({ records })` | The next card is written with these records, re-read and compared. |
| `armErase()` | The next card is written with one empty record. |
| `armLock({ expectedUid })` | The next card is made read-only only if its UID is `expectedUid`. |
| `disarm()` | Drops the armed action; the next card is read. |
| `pickContact()` | System picker of a contact's phone number, no permission needed; resolves `{ cancelled, name?, number?, mobile? }`. Rejects `no_picker` (no picker on the device or profile), `contact_not_found` or `contact_unreadable`. |
| `pickFullContact()` | System picker of a whole contact, with `READ_CONTACTS` granted; resolves `{ cancelled, vcard?, truncated? }`, the contact's vCard export read up to 64 KiB (`truncated` when bytes were left). Rejects `no_permission`, `no_picker`, `contact_not_found` or `contact_unreadable`. |
| `checkPermissions()` / `requestPermissions({ permissions: ["contacts"] })` | `{ contacts }`: the state of `READ_CONTACTS` (`granted`, `prompt`, `prompt-with-rationale`, or `denied` once refused for good). |
| `openAppSettings()` | Opens the app's page of the system settings; rejects `no_settings`. |
| `getLaunchTag()` | Records of the NDEF message that launched the app, or `null`; the call clears them. |
| `openGeo({ uri })` | Opens a `geo:` URI in the phone's default map app, without a chooser. Rejects `bad_uri` for anything but a `geo:` URI of at most 2048 characters in the form `geoUri` writes, `geo:<lat>,<lon>?q=<lat>,<lon>` with an optional percent-encoded label in parentheses; the records view drops a label that would make it longer (`sendableGeoUri`). Rejects `no_map_app` when no app handles it or the app the system picks refuses to start. |
| `addToContacts({ fields })` | Opens the Contacts app's editor for a new contact (`ACTION_INSERT` on `ContactsContract.Contacts.CONTENT_URI`), prefilled from the vCard view's fields by key: `fn` as the name, `tel` (work) and `cell` (mobile) as the phone and second phone, `email`, `org` as the company, `title` as the job title, the address as the postal address, `url` in the notes (`NfcContactInsert.java`). Nothing is saved until the user saves it there, so no permission is needed. Rejects `missing:fields`, `no_activity`, or `no_contacts_app` when no app takes the intent. |
| `setCardAlias({ enabled })` | Enables or disables the `.NfcCardAlias` activity-alias (see "Launch from a card"); the state is written only when it differs, with `DONT_KILL_APP`. The web layer passes the NFC tool setting at startup and on each change (`src/services/nfc/cardAlias.ts`). A disable waits while the app's task was started through the alias. Rejects `missing:enabled` or `no_alias`. |

### Events

| Event | Payload |
|-------|---------|
| `tag` | A card read while nothing is armed: UID, techs, chip, `maxSize`, `usedSize`, `writable`, `canMakeReadOnly`, `ndefFormatable`, records. |
| `readError` | `{ reason, uid }`: a card touched while nothing is armed could not be read; `reason` is `lost` (it left the field), `format` (malformed NDEF) or `io`. Nothing half-read is emitted as `tag`. |
| `writeProgress` | `{ action, phase, uid, chip, maxSize }`: an armed write or erase reached a phase on this card: `detected` (connected; `maxSize` is `Ndef.getMaxSize()`, or 0 on a card being formatted), `writing`, then `verifying` (skipped on a formatted card). |
| `written` | `{ action, uid, verified? }`: the armed action succeeded on this card. For a write or an erase, `verified` is `true` when the card was re-read and matched, `false` when it was formatted and could not be re-read; absent for a lock. |
| `writeError` | `{ action, reason, uid }`: the armed action failed and the plugin is disarmed. |
| `launchTag` | `{ records }`: the NDEF message that launched or re-entered the app, retained until the first listener is added. Emitted once per card touch: a relaunch from Recents or an activity rebuilt from saved state emits nothing. |
| `sharedContact` | `{ vcard, truncated }` or `{ error }`: a vCard shared to the app, read up to 64 KiB within 5 s; `error` is `refused` (a stream the app will not read), `empty` or `unreadable` (a stream not read within 5 s included). Retained and emitted once per share, like `launchTag`. |

### Failure reasons

`too_large` (the message exceeds `maxSize`, checked before touching the card),
`read_only`, `not_ndef`, `io`, `lost` (the card left the field),
`verify_failed` (the re-read differs from what was written), `wrong_card`
(lock: the UID is not the expected one, nothing is done), `cannot_lock`.

### Reader mode lifecycle

Reader mode is enabled for NFC-A, B, F and V while a session is active and
the app is in front: pausing the activity disables it, resuming re-enables
it. The armed action lives in a single slot taken atomically by the next
card, so an action applies to exactly one card and the plugin is always
disarmed afterwards, whatever the outcome. `maxSize` is Android's
`Ndef.getMaxSize()`, which already excludes the TLV header: a message of
exactly `maxSize` bytes fits, one byte more is refused.

### Launch from a card

Android matches the first record of a card against the `NDEF_DISCOVERED`
filters. `MainActivity` declares the MIME type `application/vnd.erplibre+json`
and the open-app marker: the NFC Forum external type `erplibre.ca:open`,
which Android dispatches as `vnd.android.nfc://ext/erplibre.ca:open`
(`scheme` `vnd.android.nfc`, `host` `ext`, `path`
`/erplibre.ca:open`). The whole path is compared case by case, so the type
is written lowercase, and a longer type such as `erplibre.ca:openx` opens
nothing. The activity-alias `.NfcCardAlias`, which targets
`MainActivity`, declares `text/plain` (a text record), `text/vcard`,
`text/x-vcard` and the `geo:` scheme.

"Open ERPLibre on touch" writes the marker as the card's first record, its
payload one version byte (`1`), before every content. The app receives the
whole message through the marker's filter; a phone without the app has no
activity for the marker and opens none, whatever the content. The app writes
no Android Application Record: such a record names a package, and a phone
without that package opens its Play Store page, which belongs to whoever
publishes under the name. An older card carrying the app's Android
Application Record still opens the app, through `NDEF_DISCOVERED` with its
`Tag` when one of these filters matches its first record, else through the
launcher intent, which carries no card; reading it back, the write screen
treats that record as the marker. The alias filters no `http` or `https`
scheme, which would claim every web link: the write screen offers the marker
for a geographic point only in its `geo:` form, never as an OpenStreetMap or
Google Maps link.

The alias is enabled only while the NFC tool setting is on: `setCardAlias`
follows the setting at each change and at startup, which resyncs it after an
update. The manifest declares it enabled, the default of the setting, so a
fresh install answers before the app first runs. While it is enabled, every
text, vCard or `geo:` card goes to the app, with or without an older AAR: a
vCard card shows the system chooser between the app and Contacts, a text or
`geo:` card opens the app directly unless another installed app filters the
same type. `NfcDispatcher` starts no `ACTION_VIEW` for an NDEF URI, so a map
app gets a `geo:` card only through its own `NDEF_DISCOVERED` filter. The
settings screen says so under the tool switch. Off, the app claims none of
them, and a JSON card or a card behind the open-app marker opens the app
without showing its content.

Disabling a component removes every task whose root intent names it, even
with `DONT_KILL_APP`. While a task of the app was started through the alias,
`setCardAlias` therefore leaves it enabled; the disable is applied when the
activity finishes, or by the next call from a task started otherwise.

**Trust.** `MainActivity` and `.NfcCardAlias` are exported, so any installed
app can send either an `NDEF_DISCOVERED` intent of a type they declare. The
launch path reads the intent's action and extras, never its component. The
plugin keeps a launch message only when the intent carries a `Tag` in `EXTRA_TAG`, but that is a cheap
filter: a crafted intent can carry a forged `Tag` parcel and pass it. The
residual risk is bounded by what the app does with the records: while the
tool setting is on, such an intent can bring the app to the received screen
at any time (`singleTask`, `onNewIntent`) and display its content, rendered
as text only (a URI opens nothing). Nothing is stored or acted on without a
tap: the read joins the history only through the screen's "Save to history"
button. Code that adds an action on received content must not assume the
records come from a physical card.

### Contact shared from another app

`MainActivity` declares an `ACTION_SEND` filter on `text/x-vcard` and
`text/vcard`, the types the Contacts app shares a contact under. Before the
bridge sees such an intent, `MainActivity` renames its action
(`NfcPlugin.claimSharedContact`): the send-intent plugin would otherwise
copy its stream into the app's files under a name the sender chooses. The
plugin then reads the vCard off the main thread and emits `sharedContact`,
retained like `launchTag`; the web layer listens only once the app is
unlocked and mounted, so a share made while the app was closed or locked
waits for the unlock. The NFC tool opens its write wizard on the Contact
writer, step 2, with the banner "Filled from the share".

**Trust.** Any app can send this intent. The stream is read only from a
`content:` URI of another app's provider (never `file:`, never this app's
own providers, which would let the sender make the app read its private
files), at most 64 KiB, decoded as UTF-8; `EXTRA_TEXT` is cut to the same
length. Only the first contact is parsed, every field is flattened to one
line of at most 256 code points, and the values are only shown as escaped
text and written to a card on the user's tap. A share holding several
contacts says that only the first one is taken.

### Permissions

`NFC`, with `android.hardware.nfc` declared `required="false"` so phones
without NFC can install. `READ_CONTACTS` is declared and asked for only when
the user taps the phone-contact button of the Contact writer, while the
system may still ask. Granted, the whole contact is read; refused, the
phone-number picker still gives the name and one number through a one-shot
read grant, and the editor says that the rest needs the permission. Once it
is refused for good, the editor offers a button to the app's settings.

<!-- [fr] -->

## SmsGatewayPlugin

**Fichiers :**
- Pont TS : `src/plugins/smsGatewayPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/SmsGatewayPlugin.java`
- Service : `SmsGatewayService.java` — service de premier plan de type `specialUse`
- Récepteurs : `SmsResultReceiver.java`, `SmsInboundReceiver.java`, `SmsBootReceiver.java`
- File persistante : `SmsOutbox.java` (SQLite `erplibre_sms.db`)
- Réglages et compteurs : `SmsGatewayConfig.java` (SharedPreferences)
- Transport vers Odoo : `OdooReporter.java`
- Logique pure testable : `src/utils/smsGatewayUtils.ts`
- Écran : `src/components/options/sms_gateway/` — route `/options/sms_gateway`

**Nom d'enregistrement :** `SmsGateway`, et non `SmsGatewayPlugin`.

Transforme le téléphone en voie d'envoi des SMS d'un serveur Odoo distant. Le
téléphone INTERROGE Odoo en HTTPS sortant, envoie par sa propre carte SIM et
rend compte de chaque accusé. Le serveur ne joint jamais le téléphone : une
adresse dynamique et un NAT d'opérateur n'y changent rien, et aucune URL
publique n'est exposée. Trois routes portent tout, et elles ne nomment pas le
module parce que le module a été renommé et le protocole non :
`/erplibre_sms/poll` demande du travail et vaut signal de vie,
`/erplibre_sms/report` rend les accusés, `/erplibre_sms/inbound` remet un
message reçu.

Chaque corps est signé en HMAC-SHA256 sous l'en-tête `X-Erplibre-Signature`.

### API

| Méthode | Description |
|---------|-------------|
| `getCapabilities()` | Permissions, état de la SIM, cartes SIM, version d'Android, limite système de segments, et si l'application est le gestionnaire de SMS par défaut. |
| `requestSmsPermissions()` | Demande `SEND_SMS` et `RECEIVE_SMS` à l'exécution. |
| `configure(options)` | Enregistre l'URL d'Odoo, le secret HMAC, l'identifiant d'appareil, et au choix la SIM, la journalisation des corps, la tolérance du HTTP en clair vers une adresse privée, et l'audio d'appel de démonstration. **Refuse une URL non HTTPS**, sauf une adresse de bouclage, l'hôte d'un émulateur, ou une adresse privée quand `allowPlainLan` est posé. |
| `startGateway()` / `stopGateway()` | Démarre ou arrête le service. Refuse de démarrer sans permission ou sans configuration. |
| `getStatus()` | Service en marche, connecté, file, rapports en attente, segments de la dernière minute, dernière erreur. |
| `kick()` | Force un tour de boucle après une reconfiguration. |
| `clearLastError()` | Efface l'erreur affichée. |
| `requestDialerRole()` / `releaseDialerRole()` | Ouvre le dialogue système proposant le rôle de composeur, ou le rend. |
| `journalEntries(query)` / `clearJournal()` | Lit ou vide le journal local. |
| `requestBatteryExemption()` / `requestExactAlarms()` | Ouvre les écrans système dont dépend le cadencement. |

L'écran ne relit jamais ce qui est stocké : les trois champs partent vides à
chaque ouverture, et le greffon n'expose aucun accesseur pour eux.

### Trois points de conception à connaître avant d'y toucher

**L'action de l'intention d'accusé est FIXE.** Un `IntentFilter` apparie par
égalité exacte de chaîne : une action construite par travail
(`…SMS_SENT/<travail>/<indice>`) ne serait appariée par aucun filtre, et
**tous les accusés seraient perdus**. Odoo conclurait à un échec pour des
messages réellement partis, puis republierait — fausses alertes et doublons
systématiques. Ce qui rend chaque `PendingIntent` distinct est un code de
requête PERSISTÉ (`SmsGatewayConfig.nextRequestCode()`), que `filterEquals`
ignore. Un compteur en mémoire repartirait à 1 après un redémarrage et
mélangerait les statuts entre destinataires.

**La file est persistante, et un rapport est re-signé à chaque tentative.** Un
travail est écrit dans SQLite avant toute tentative : la mort du processus ne
perd rien. L'horodatage et le nonce de l'enveloppe sont posés juste avant
chaque envoi, et non à la mise en file : le serveur n'accepte une signature
que dans une fenêtre de quelques minutes, si bien qu'un rapport mis en file
pendant une coupure deviendrait sinon définitivement irrecevable et bloquerait
derrière lui tous les rapports valides. Le doublon reste impossible : chaque
évènement porte un numéro de séquence que le serveur ordonne.

**Le type de service est `specialUse`, pas `dataSync`.** Android 15 plafonne
`dataSync` à six heures par vingt-quatre, ce qu'aucun canal d'alerte permanent
ne tient. L'application n'étant pas distribuée par Google Play, la
justification que Play exigerait ne s'applique pas.

### Limite de débit d'Android

Vérifiée dans les sources AOSP (`SmsUsageMonitor.java`, étiquettes
`android-15.0.0_r36` et `android-16.0.0_r3`) : `DEFAULT_SMS_MAX_COUNT = 30`
sur `DEFAULT_SMS_CHECK_PERIOD = 60000` ms, compté **par nom de paquet** et
**en segments**. Au-delà, le système empile un dialogue de confirmation — sur
un téléphone que personne ne regarde, cela signifie que rien ne part.

Le service s'étale donc sous la limite, avec un intervalle minimal de 2,5 s et
un budget par défaut de 24 segments par minute. Conséquence à annoncer :
**40 destinataires prennent environ 100 secondes en GSM-7, et plus de trois
minutes en UCS-2.** Un seul `ç` minuscule suffit à faire basculer un message
en UCS-2 : il n'est pas dans l'alphabet GSM 03.38, contrairement au `Ç`
majuscule.

### Permissions ajoutées au manifeste

`SEND_SMS`, `RECEIVE_SMS`, `BROADCAST_SMS`, `READ_PHONE_STATE` (facultative,
pour nommer les cartes SIM), `RECEIVE_BOOT_COMPLETED`, `FOREGROUND_SERVICE`,
`FOREGROUND_SERVICE_SPECIAL_USE` et `FOREGROUND_SERVICE_DATA_SYNC`.

Le manifeste pose `android:allowBackup="false"` : le secret HMAC et les
numéros en attente ne quittent jamais l'appareil par une sauvegarde Android.

### Prérequis serveur

Le module Odoo `erplibre_mobile_gateway` doit être installé, une fiche
passerelle déclarée avec le même identifiant d'appareil, et le secret HMAC
présent dans l'ENVIRONNEMENT du processus Odoo — jamais en base, qui voyage
dans chaque sauvegarde.

## NfcPlugin

**Fichiers :**
- Pont TS : `src/plugins/nfcPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/nfc/NfcPlugin.java`
- Identification de la puce : `NfcChipGuess.java` ; filtrage du lancement : `NfcLaunchGuard.java` ;
  état de l'alias des cartes : `NfcCardAlias.java` ; lectures bornées de vCard
  et contrôles du partage : `NfcVCardShare.java`
- Logique pure testable : `src/services/nfc/` (encodage NDEF, vCard, modèles)
- Écrans : Options › NFC

**Nom d'enregistrement :** `NfcPlugin`.

Lit et écrit des cartes NFC (NDEF) quand l'application est au premier plan.

### API

| Méthode | Description |
|---------|-------------|
| `getStatus()` | `{ supported, enabled }` : un adaptateur NFC existe / il est activé. |
| `openSettings()` | Ouvre les réglages NFC du système, ou les réglages sans fil là où cet écran manque ; rejette `no_settings` si aucun n'existe. |
| `startSession()` | Active le mode lecteur ; rejette `nfc_unsupported` sans adaptateur. |
| `stopSession()` | Désactive le mode lecteur et désarme. |
| `armWrite({ records })` | La prochaine carte reçoit ces enregistrements, relus et comparés. |
| `armErase()` | La prochaine carte reçoit un seul enregistrement vide. |
| `armLock({ expectedUid })` | La prochaine carte est mise en lecture seule seulement si son UID est `expectedUid`. |
| `disarm()` | Abandonne l'action armée ; la carte suivante est lue. |
| `pickContact()` | Sélecteur du numéro d'un contact, sans permission ; rend `{ cancelled, name?, number?, mobile? }`. Rejette `no_picker` (aucun sélecteur sur l'appareil ou le profil), `contact_not_found` ou `contact_unreadable`. |
| `pickFullContact()` | Sélecteur d'un contact entier, `READ_CONTACTS` accordée ; rend `{ cancelled, vcard?, truncated? }`, l'export vCard du contact lu jusqu'à 64 Kio (`truncated` quand il restait des octets). Rejette `no_permission`, `no_picker`, `contact_not_found` ou `contact_unreadable`. |
| `checkPermissions()` / `requestPermissions({ permissions: ["contacts"] })` | `{ contacts }` : l'état de `READ_CONTACTS` (`granted`, `prompt`, `prompt-with-rationale`, ou `denied` une fois refusée pour de bon). |
| `openAppSettings()` | Ouvre la page de l'application dans les réglages du système ; rejette `no_settings`. |
| `getLaunchTag()` | Enregistrements du message NDEF qui a lancé l'application, ou `null` ; l'appel les efface. |
| `openGeo({ uri })` | Ouvre un URI `geo:` dans l'application de cartes par défaut du téléphone, sans sélecteur. Rejette `bad_uri` pour tout sauf un URI `geo:` d'au plus 2048 caractères de la forme qu'écrit `geoUri`, `geo:<lat>,<lon>?q=<lat>,<lon>` avec un libellé facultatif encodé en pourcentage entre parenthèses ; la vue des enregistrements retire un libellé qui le rendrait plus long (`sendableGeoUri`). Rejette `no_map_app` quand aucune application ne le gère ou que celle que choisit le système refuse de démarrer. |
| `addToContacts({ fields })` | Ouvre l'éditeur de l'application Contacts sur un nouveau contact (`ACTION_INSERT` sur `ContactsContract.Contacts.CONTENT_URI`), prérempli des champs de la vue vCard par clé : `fn` comme nom, `tel` (travail) et `cell` (cellulaire) comme téléphone et second téléphone, `email`, `org` comme entreprise, `title` comme fonction, l'adresse comme adresse postale, `url` dans les notes (`NfcContactInsert.java`). Rien n'est enregistré avant que l'utilisateur l'enregistre là, aucune permission n'est donc requise. Rejette `missing:fields`, `no_activity`, ou `no_contacts_app` quand aucune application ne prend l'intent. |
| `setCardAlias({ enabled })` | Active ou désactive l'activity-alias `.NfcCardAlias` (voir « Lancement par une carte ») ; l'état n'est écrit que s'il diffère, avec `DONT_KILL_APP`. La couche web lui passe le réglage de l'outil NFC au démarrage et à chaque changement (`src/services/nfc/cardAlias.ts`). Une désactivation attend tant que la tâche de l'application a été lancée par l'alias. Rejette `missing:enabled` ou `no_alias`. |

### Événements

| Événement | Charge |
|-----------|--------|
| `tag` | Une carte lue sans action armée : UID, technologies, puce, `maxSize`, `usedSize`, `writable`, `canMakeReadOnly`, `ndefFormatable`, enregistrements. |
| `readError` | `{ reason, uid }` : une carte approchée sans action armée n'a pas pu être lue ; `reason` vaut `lost` (elle a quitté le champ), `format` (NDEF mal formé) ou `io`. Rien de lu à moitié n'est émis en `tag`. |
| `writeProgress` | `{ action, phase, uid, chip, maxSize }` : une écriture ou un effacement armé a atteint une phase sur cette carte : `detected` (connectée ; `maxSize` est `Ndef.getMaxSize()`, ou 0 sur une carte en cours de formatage), `writing`, puis `verifying` (omise sur une carte formatée). |
| `written` | `{ action, uid, verified? }` : l'action armée a réussi sur cette carte. Pour une écriture ou un effacement, `verified` vaut `true` quand la carte a été relue et correspond, `false` quand elle a été formatée et n'a pas pu être relue ; absent pour un verrou. |
| `writeError` | `{ action, reason, uid }` : l'action armée a échoué et le plugin est désarmé. |
| `launchTag` | `{ records }` : le message NDEF qui a lancé ou ramené l'application, retenu jusqu'à l'ajout du premier écouteur. Émis une fois par contact de carte : un relancement depuis les Récents ou une activité reconstruite depuis l'état sauvegardé n'émet rien. |
| `sharedContact` | `{ vcard, truncated }` ou `{ error }` : une vCard partagée vers l'application, lue jusqu'à 64 Kio en 5 s au plus ; `error` vaut `refused` (un flux que l'application ne lit pas), `empty` ou `unreadable` (un flux non lu en 5 s compris). Retenu et émis une fois par partage, comme `launchTag`. |

### Raisons d'échec

`too_large` (le message dépasse `maxSize`, vérifié avant de toucher la carte),
`read_only`, `not_ndef`, `io`, `lost` (la carte a quitté le champ),
`verify_failed` (la relecture diffère de l'écriture), `wrong_card` (verrou :
l'UID n'est pas celui attendu, rien n'est fait), `cannot_lock`.

### Cycle de vie du mode lecteur

Le mode lecteur est actif pour NFC-A, B, F et V tant qu'une session est
ouverte et que l'application est au premier plan : la mise en pause de
l'activité le désactive, la reprise le réactive. L'action armée tient dans
un seul emplacement pris de façon atomique par la carte suivante : une
action s'applique à exactement une carte et le plugin est toujours désarmé
ensuite, quelle que soit l'issue. `maxSize` est le `Ndef.getMaxSize()`
d'Android, qui exclut déjà l'en-tête TLV : un message d'exactement
`maxSize` octets passe, un octet de plus est refusé.

### Lancement par une carte

Android compare le premier enregistrement d'une carte aux filtres
`NDEF_DISCOVERED`. `MainActivity` déclare le type MIME
`application/vnd.erplibre+json` et le marqueur d'ouverture : le type externe
NFC Forum `erplibre.ca:open`, qu'Android distribue comme
`vnd.android.nfc://ext/erplibre.ca:open` (`scheme` `vnd.android.nfc`,
`host` `ext`, `path` `/erplibre.ca:open`). Le chemin entier se compare en
respectant la casse : le type s'écrit en minuscules, et un type plus long
comme `erplibre.ca:openx` n'ouvre rien. L'activity-alias
`.NfcCardAlias`, qui vise `MainActivity`, déclare `text/plain` (un
enregistrement texte), `text/vcard`, `text/x-vcard` et le schéma `geo:`.

« Ouvrir ERPLibre au toucher » écrit le marqueur en premier enregistrement de
la carte, avant tout contenu, sa charge utile un octet de version (`1`).
L'application reçoit le message entier par le filtre du marqueur ; un
téléphone sans l'application n'a aucune activité pour le marqueur et n'en
ouvre aucune, quel que soit le contenu. L'application n'écrit aucun Android
Application Record : un tel enregistrement nomme un paquet, et un téléphone
sans ce paquet ouvre sa page du Play Store, qui appartient à quiconque publie
sous ce nom. Une carte plus ancienne portant l'Android Application Record de
l'application l'ouvre encore, par `NDEF_DISCOVERED` avec son `Tag` si l'un
de ces filtres correspond à son premier enregistrement, sinon par
l'intention du lanceur, qui ne porte aucune carte ; relu, l'écran d'écriture
traite cet enregistrement comme le marqueur. L'alias ne filtre aucun schéma
`http` ou `https`, qui réclamerait tout lien web : l'écran d'écriture n'offre
le marqueur pour un point géographique que sous sa forme `geo:`, jamais en
lien OpenStreetMap ou Google Maps.

L'alias n'est actif que si le réglage de l'outil NFC l'est : `setCardAlias`
suit le réglage à chaque changement et au démarrage, ce qui le resynchronise
après une mise à jour. Le manifeste le déclare actif, la valeur par défaut du
réglage, si bien qu'une nouvelle installation répond avant le premier
lancement. Tant qu'il est actif, toute carte texte, vCard ou `geo:` va à
l'application, avec ou sans un ancien AAR : une carte vCard affiche le
sélecteur du système entre l'application et Contacts, une carte texte ou
`geo:` ouvre directement l'application, sauf si une autre application
installée filtre le même type. `NfcDispatcher` ne lance aucun `ACTION_VIEW`
pour un URI NDEF : une application de cartes ne reçoit une carte `geo:` que
par son propre filtre `NDEF_DISCOVERED`. L'écran des réglages le dit sous
l'interrupteur de l'outil. Désactivé, l'application n'en réclame aucune, et
une carte JSON ou une carte derrière le marqueur d'ouverture ouvre
l'application sans montrer son contenu.

Désactiver un composant retire toute tâche dont l'intention racine le
nomme, même avec `DONT_KILL_APP`. Tant qu'une tâche de l'application a été
lancée par l'alias, `setCardAlias` le laisse donc actif ; la désactivation
se fait quand l'activité se termine, ou au prochain appel depuis une tâche
lancée autrement.

**Confiance.** `MainActivity` et `.NfcCardAlias` sont exportées : toute
application installée peut envoyer à l'une ou l'autre une intention
`NDEF_DISCOVERED` d'un type qu'elles déclarent. Le chemin de lancement lit
l'action et les extras de l'intention, jamais son composant. Le
plugin ne garde un message de lancement que si l'intention porte un `Tag`
dans `EXTRA_TAG`, mais ce n'est qu'un filtre peu coûteux : une intention
forgée peut porter un `Tag` fabriqué et le franchir. Le risque résiduel est
borné par ce que l'application fait des enregistrements : tant que le
réglage de l'outil est actif, une telle intention peut amener l'application
sur l'écran de carte reçue à tout moment (`singleTask`, `onNewIntent`) et
afficher son contenu, rendu en texte seulement (un URI n'ouvre rien). Rien
n'est conservé ni exécuté sans un appui : la lecture ne rejoint
l'historique que par le bouton « Enregistrer dans l'historique » de l'écran.
Le code qui ajoute une action sur un contenu reçu ne doit pas supposer que
les enregistrements viennent d'une carte physique.

### Contact partagé depuis une autre application

`MainActivity` déclare un filtre `ACTION_SEND` sur `text/x-vcard` et
`text/vcard`, les types sous lesquels l'app Contacts partage un contact.
Avant que le pont ne voie une telle intention, `MainActivity` renomme son
action (`NfcPlugin.claimSharedContact`) : sinon le plugin send-intent
copierait son flux dans les fichiers de l'application sous un nom choisi par
l'expéditeur. Le plugin lit ensuite la vCard hors du fil principal et émet
`sharedContact`, retenu comme `launchTag` ; la couche web n'écoute qu'une
fois l'application déverrouillée et montée, si bien qu'un partage fait
pendant que l'application était fermée ou verrouillée attend le
déverrouillage. L'outil NFC ouvre son assistant d'écriture sur le rédacteur
Contact, étape 2, avec le bandeau « Rempli depuis le partage ».

**Confiance.** Toute application peut envoyer cette intention. Le flux n'est
lu que depuis un URI `content:` du fournisseur d'une autre application
(jamais `file:`, jamais les fournisseurs de l'application elle-même, qui
permettraient à l'expéditeur de lui faire lire ses fichiers privés), 64 Kio
au plus, décodé en UTF-8 ; `EXTRA_TEXT` est coupé à la même longueur. Seul
le premier contact est lu, chaque champ est ramené à une ligne d'au plus 256
points de code, et les valeurs ne sont affichées qu'en texte échappé et
écrites sur une carte qu'au toucher de l'utilisateur. Un partage de
plusieurs contacts dit que seul le premier est repris.

### Permissions

`NFC`, avec `android.hardware.nfc` déclaré `required="false"` pour que les
téléphones sans NFC puissent installer. `READ_CONTACTS` est déclarée et
demandée seulement quand l'utilisateur touche le bouton du contact du
téléphone dans le rédacteur Contact, tant que le système peut encore la
demander. Accordée, le contact entier est lu ; refusée, le sélecteur de
numéros donne encore le nom et un numéro par une autorisation de lecture
ponctuelle, et l'éditeur dit que le reste demande la permission. Une fois
refusée pour de bon, l'éditeur offre un bouton vers les réglages de
l'application.

<!-- [en] -->

## NoteSharePlugin

**Files:**
- TS bridge: `src/plugins/noteSharePlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/share/NoteSharePlugin.java`
- Pure, testable zip writer: `android/app/src/main/java/ca/erplibre/home/share/NoteZip.java`
- Caller: the note share sheet, « .zip archive » mode

**Registration name:** `NoteShare`.

Writes the zip of a shared note natively, as a stream: a video of several
hundred MB never goes through the web view, neither whole nor in base64.

### API

| Method | Description |
|--------|-------------|
| `zip({ id, out, files, texts })` | Writes `texts` (`{ name, text }`, UTF-8, compressed) then `files` (`{ path, name }`, `path` absolute, read in place through a 64 KiB buffer, stored without compression) and resolves `{ path, bytes }`. `out` starts with the absolute path of `cache/share/`; what follows is the wanted name, cleaned by `NoteZip.safeFileName`, so `path` is the file actually written and never lies outside `cache/share/`. An `id` already running is rejected (« id in use »). |
| `cancel({ id })` | The zip stops at its next buffer, deletes its partial file and rejects with code `CANCELLED`. An unknown `id` is no error. |
| `print({ html, title })` | Renders the complete HTML document `html` in an off-screen `WebView` (file access on, so `file://` pictures load) and, once the page has loaded, hands its print adapter to Android's `PrintManager`: the print dialog opens, to print or to save as PDF. The job is named `safeFileName(title)`. Resolves when the dialog is launched. |
| `noteShareProgress` event | `{ id, done, total }` in bytes over the texts and files, at most every 250 ms per zip. |

### Behaviour

- The zip runs on a worker thread; its `id` is reserved on the bridge thread
  first, so a `cancel()` sent before the worker starts still stops it.
- Any failure (a missing source, a full disk) deletes the partial zip too.
- `safeFileName` replaces `/ \ : * ? " < > |` and control characters with
  `_`, turns each run of spaces into one, trims, cuts at 80 characters
  without splitting a surrogate pair, and gives `note` for an empty title.
- The file is shared from `cache/share/`, which the existing `cache-path`
  entry of `file_paths.xml` already covers; only that folder is cleared,
  at the next share and at startup.
- `print` runs on the UI thread. The `WebView` is held in a set until the
  print adapter's `onFinish` (a wrapper adapter), then destroyed; a failure
  before the dialog destroys it at once. `handleOnDestroy` releases the ones
  still held.
- `handleOnDestroy` stops the worker (`shutdownNow`).

## MediaLibraryPlugin

**Files:**
- TS bridge: `src/plugins/mediaLibraryPlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/media/MediaLibraryPlugin.java`
- Pure, testable grant flags: `android/app/src/main/java/ca/erplibre/home/media/TreeGrant.java`
- Pure, testable scan rules: `NaturalOrder.java` (file order), `MediaKinds.java`
  (audio, video or neither), `TreeWalk.java` (the walk), `MediaTags.java`,
  `MediaCovers.java`, in the same folder; `DocumentsChildren.java` lists a
  folder through `DocumentsContract`
- Pure, testable guard of the URIs opened: `MediaUris.java`
- « All phone media » source: `MediaAccess.java` (permission aliases per
  Android version), `MediaStoreFolders.java` (rows grouped into folders,
  pure and testable), `MediaStoreQuery.java` (the media index query)

**Registration name:** `MediaLibrary`.

Holds the folder roots of the media library: trees chosen in Android's
folder picker, read in place, never copied.

### API

| Method | Description |
|--------|-------------|
| `pickRoot()` | Opens `ACTION_OPEN_DOCUMENT_TREE`, local folders only (`EXTRA_LOCAL_ONLY`: the phone's storage, an SD card, USB storage), and resolves `{ root: { uri, name, writable } }`, or `{ root: null }` when the picker is closed. `uri` is the tree URI as the grant holds it; `name` is the folder's display name. Rejects with code `no_picker` when no picker exists, `not_persisted` when no read grant can be kept. |
| `releaseRoot({ uri })` | Gives the tree's grant back, read and write. A grant not held is no error; a missing `uri` is rejected (« uri is required »). |
| `scan({ scanId, source: "saf", uri })` | Walks the tree once and resolves `{ folders: [{ relPath, name, coverUri, coverModified, files: [{ name, uri, kind, mime, size, lastModified, tags: null }] }], skipped }`: the folders holding audio or video, in natural order of `relPath` (display names joined by `/`, `""` for the root), their files in file order, `coverUri` the folder's best-ranked image. `skipped` counts the subfolders and the twice-listed names left out. Rejects with code `denied` (grant withdrawn), `gone` (tree moved or deleted, volume unplugged), also when the root is lost during the walk, `cancelled`, `busy` (another scan runs), `invalid_arguments`, `uri_not_allowed` (`uri` is not a tree the app holds a grant for), `failed` (anything else, a listing still loading included). |
| `scan({ scanId, source: "mediastore" })` | Reads Android's media index, the audio collection when its kind is granted, then the video one, and resolves `{ folders, skipped, kinds }`, `kinds` being `{ audio, video }`, the collections read: every folder of the phone holding audio or video, Download included, each file with its `tags` (`{ durationMs, title, artist, album }`, MediaStore's `<unknown>` read as `null`) and `uri` a `content://media/` item; `coverUri` is always `null` (no image permission), `skipped` is 0. A folder's `relPath` is `RELATIVE_PATH` (Android 10 and later), prefixed by the volume off the primary storage, else the folder of `DATA` under the primary storage. Rejects `denied` when neither kind is granted or the query is refused, `failed` when the provider answers no cursor: the index is then kept. The library keeps the stored tracks of a kind not read and marks the source `denied`, so a single permission withdrawn empties no album. |
| `mediaAccess()` | Resolves `{ audio, video }`: the state (`granted`, `denied`, `prompt`, `prompt-with-rationale`) of the permission that reads each kind, `READ_MEDIA_AUDIO` and `READ_MEDIA_VIDEO` from Android 13, `READ_EXTERNAL_STORAGE` for both below. Asks nothing. |
| `requestMediaAccess()` | Asks those permissions in one request (two dialogs from Android 13, one below), then resolves as `mediaAccess()`. Called only when the person turns « All phone media » on. |
| `cancelScan({ scanId })` | The running scan rejects `cancelled` before its next folder (before its next row of the media index for `mediastore`). An unknown `scanId` is no error. |
| `readTags({ uris })` | Resolves `{ tags: [{ uri, ok, durationMs, title, artist, album }] }`, one per URI in order, read by `MediaMetadataRetriever` (artist, else album artist); blank tags read `null`, an unreadable file `ok: false`, a refused URI `ok: false` with `error: "uri_not_allowed"`. |
| `makeCover({ albumId, coverUri, trackUris })` | Writes the album's cover from `coverUri`, else from the embedded picture of the first of the first three `trackUris` that has one, and resolves `{ uri }` (its `file://` URL), or `{ uri: null }` when no picture decodes, a former cover of the album then deleted. A source that cannot be read, or a failed write, keeps the former cover and answers it (`null` when there is none). The URL is the same at each rewrite, so a display that must show a new cover adds a version of its own (for example `?v=` and the album's `updatedAt`). Rejects with code `invalid_id` for an id that is not 24 lower-case hex, `uri_not_allowed` when `coverUri` or one of `trackUris` is refused, « no storage » without an external files folder. |
| `deleteCovers({ keep })` | Deletes every cover file (and any `.part` left by a write cut short) whose album id is not in `keep` and resolves `{ deleted }`. A missing `keep` is rejected rather than read as an empty list. |
| Event `scanProgress` | `{ scanId, folders, files }`: folders listed and files seen, at most every 250 ms. |

### Grants

- The picker is asked `TreeGrant.ASK`: read, write, persistable and prefix
  (195). The answer's read and write modes are taken persistably; a
  provider that refuses write leaves a read-only root (`writable: false`),
  one that refuses read rejects `not_persisted`.
- The name is read on a thread of its own; a failure after the grant gives
  it back, so the web layer never receives a URI the app does not keep.
- `releaseUnusedGrants`, at start, gives back every persistable grant no
  note references, except the library's roots, read from the index
  (`MediaLibraryStore.safRootUris`); a root list that cannot be read
  releases nothing.
- `handleOnDestroy` sets every scan's cancel flag and stops the threads
  (`shutdownNow`).

### URIs opened

The plugin reads with the app's identity, so it opens a URI from the web
layer only when the person's grant already covers it (`MediaUris`):

- a tree held by a persisted read grant, for `scan`, or a document of that
  tree (`content://<authority>/tree/<id>/document/<id>`) for `readTags` and
  `makeCover`; that the document lies under the tree is checked by the
  provider itself (`isChildDocument`), on every tree URI;
- an item of Android's media index (`content://media/external/audio/media/<n>`,
  or `video`), only for a kind whose permission is granted.

Anything else is refused with `uri_not_allowed`: `file:`, `http(s):`,
`android.resource:`, a single-document grant, a tree not held, a query or
fragment, and every authority of the app's own package (its FileProvider).
The library reads a root refused this way as `denied`.

### Limits

- Folders deeper than 24 levels under the root are not entered; each one
  counts in `skipped`, as does a subfolder that cannot be listed. Only the
  root's own listing decides `denied` or `gone`, and an unreadable
  subfolder costs only itself. After a subfolder failed, the root is
  listed once more at the end: a volume unplugged or a grant withdrawn
  during the walk fails it rather than answering an emptied root.
- A name a folder lists twice keeps its first entry (folders and files
  apart); the others count in `skipped`.
- Names starting with a dot (files and folders) are never read. Playlists
  (`m3u`, `m3u8`, `pls`, `cue`) are not media.
- A listing the provider marks as still loading (`EXTRA_LOADING`) is never
  taken as complete: a subfolder is skipped, a root fails.
- One scan at a time, on a thread of its own; tags and covers on two
  others.
- Covers are JPEG, quality 80, long edge 512 px, written to
  `media_covers/<albumId>.jpg` under `getExternalFilesDir(null)` through
  `NoteFilePaths.copyTarget`, through `<albumId>.jpg.part` renamed once
  complete. An image with transparency is laid on white; the EXIF
  orientation turns it upright. The folder's image is taken by rank:
  `cover`, `folder`, `front`, each `.jpg`, `.jpeg`, `.png`, case ignored.

## MediaPlayerPlugin

**Files:**
- TS bridge: `src/plugins/mediaPlayerPlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/media/MediaPlayerPlugin.java`
- Pure, testable volume step: `android/app/src/main/java/ca/erplibre/home/media/VolumeStep.java`
- The service it drives: `MediaPlaybackService.java`, in the same folder
- Resume, pure and testable: `ResumePolicy.java`, `ResumeStore.java`, `LastSession.java`, `IsoTime.java`; the media button receiver `PlayerButtonReceiver.java`, same folder
- Video: `VideoOverlay.java`, with `FloatSnap.java` and `OverlayRect.java` pure and testable, same folder; the window's aspect `android/app/src/main/java/ca/erplibre/home/PipAspect.java`; the placement `src/services/media/videoPlacement.ts`
- Picture-in-picture: `PipControl.java`, `PipExit.java` (pure and testable), same folder; `MainActivity.java` hands it Home and each PiP change
- Library mirror for media tags: `LibraryMirror.java`, `TagAlbumResolver.java` (pure and testable), same folder; `src/services/media/libraryMirror.ts`
- Media tag actions: `MediaTag.java` (the format), `TagRoute.java` (where each action goes), pure and testable, same folder
- Caller: `src/services/media/mediaPlayerService.ts` (`env.mediaPlayer`)

**Registration name:** `MediaPlayer`.

Drives the media library's player, `MediaPlaybackService` (Media3, a
foreground service of type `mediaPlayback` with its media notification),
through a Media3 `MediaController`.

### API

| Method | Description |
|--------|-------------|
| `state()` | Resolves `{ active, playing, buffering, album, index, count, item, positionMs, at, shuffle, repeat }`. `active` is true while a queue plays or is about to (items, buffering or ready): false after Stop, at the end of an album and with no service. `album` is `{ albumId, albumName, rootId, rootKind, rootUri, relPath }` or `null`; `item` is `{ fileName, title, artist, kind, durationMs }` (`title` the tag, else the file name without extension; `durationMs` `null` while unknown) or `null`; `positionMs` was read at `at` (Unix ms); `repeat` is `off`, `all` or `one`. With no service running and no controller, resolves an inactive state without binding the service. |
| `playAlbum({ album, startFile, positionMs, tags, strings })` | Sends the request as one JSON string to the service, which lists the album's folder again (root + `relPath`), queues it in file order and plays from `startFile` at `positionMs` (the first file at 0 when `startFile` is `null` or gone). `tags` maps a file name to `{ title, artist }`; `strings` holds the texts shown outside the web view (the notification's `channel` and `stop`, the resume notice, the video window's labels). Resolves once queued; rejects with the service's code: `invalid_arguments`, `not_found`, `denied`, `uri_not_allowed`, `empty`, `superseded` (a Stop, a pause or another album came while it loaded), `failed`. |
| `play()`, `pause()` | Plays or pauses the queue. |
| `next()`, `previous()` | The next file (the first again with repeat `all`); the start of the file after its first seconds, else the previous file. |
| `seekTo({ positionMs })` | Moves in the current file. Rejects `invalid_arguments` for a missing or negative position. |
| `setShuffle({ on })` | Shuffles the play order only; the queue keeps the album's order. Rejects `invalid_arguments` without `on`. |
| `setRepeat({ mode })` | `off`, `all` (the album) or `one` (the file). Rejects `invalid_arguments` for another name. |
| `stop()` | Sends the service's STOP: the sound and the notification stop, the queue stays in the service, inactive. Resolves at once when no service runs. |
| `volume()` | Resolves `{ level, max }` of Android's music stream. Needs no service. |
| `adjustVolume({ direction })` | One step `up` or `down` on the music stream, Android's volume panel shown, and resolves the new `{ level, max }`. Rejects `invalid_arguments` for another direction. |
| `positions()` | Resolves `{ positions: [{ albumId, rootId, fileName, positionMs, updatedAt }] }`, the positions the service saved, by album id; `fileName` `null` for an album played to its end. Reads the player's storage and never binds the service. |
| `lastSession()` | Resolves `{ session }`: `{ album, fileName, positionMs, shuffle, repeat, title, single }` of the last queue (`title` the file's tag, else its name without extension; `single` true when that file alone was queued, a song a media tag played alone), or `null`. Reads the player's storage, binds nothing and starts nothing. |
| `resumeLast({ strings })` | Plays the last queue from its file and position, with its shuffle and repeat, through the service's `RESUME_LAST`; the album is listed again like `playAlbum`. Rejects `no_session` at once without a last queue, else with the `playAlbum` codes. |
| `forgetRoot({ rootId })` | For a removed root: the service's `FORGET_ROOT` stops its album if it is queued; its positions and the last queue when it is that root's are forgotten, directly in the player's storage when no service runs. Rejects `invalid_arguments` without `rootId`. |
| `dismiss()` | Puts the last queue away: the service's `DISMISS` saves where it was, stops and clears the queue; the last queue is forgotten (directly in the storage when no service runs); the positions stay. |
| Event `state` | The `state()` object after each change of the player or of the album. `{ active: false, … }` when the service goes away. |
| Event `trackSkipped` | `{ fileName, code }`: a file the service could not play and skipped (`denied`, `not_found`, `uri_not_allowed`, `failed`); `fileName` `null` and `code` `all_unreadable` when no file of the album plays. |
| `setVideoMode({ mode, rect })` | Places the current video: `none` (sound only), `inline` (over `rect`, `{ x, y, width, height }` in CSS px from the web view's corner), `full` or `floating`. Rejects `invalid_arguments` for another mode, or `inline` without a `rect` of positive size. With no service running and no controller, hides the video and binds nothing. |
| `mirrorLibrary({ roots, albums, strings })` | Copies the library for the media tags read with the app closed, whose index lives in the SQLCipher base the web view opens: `roots` `[{ id, kind, uri, name }]` and `albums` `[{ id, rootId, relPath, name }]` go to the SharedPreferences `erplibre_media_library` (private; tree URIs and folder names, no file), `strings` to the player's texts. At most 20 000 albums (the app sends the first 20 000 in the order of the album list). Writes on a background thread, one write after the other; binds nothing and plays nothing. Rejects `invalid_arguments` for a missing list or more albums. The app sends it at start and after each scan and each removal of a root. |
| `tagAction({ text })` | Runs the action of a media tag's text, as a tag touched with the app closed does. Volume down or up steps the music stream, Android's volume panel shown, without the service, and resolves `{ done: "volume", level, max }`. Next and previous with no service running reject `nothing_playing`. The other actions go to the service's `TAG` command with the text as it is, parsed there again, and resolve `{ done: "session" }`: play/pause pauses what plays or plays what is paused (an ended album starts again at its first file) and, with nothing queued, resumes the last queue like `resumeLast`; next moves to the next file (nothing at the last one); previous is the start of the file after its first seconds, else the previous file; with nothing queued they reject `nothing_playing`. An album is found in the library's mirror and plays as described under Resume (rejects `not_found`, `ambiguous`, or the codes of `playAlbum`). Rejects `invalid_arguments` for a text that is not a media tag, before any binding, else with the service's code (`nothing_playing`, or those of `resumeLast`). |
| `startTagActivity({ text })` | Starts an album tag's text through `MediaKeyActivity`, for a Stream Deck album key pressed while the app is hidden: Android 12 and later let the player enter the foreground only while the app has a visible activity. Resolves `{ started: true }` once the activity has started within 1.5 s; the activity then plays the album as `MediaTagActivity` does and says its own failures. Resolves `{ started: false }` otherwise (Android blocks a background start without an error), and a late start then runs nothing. Rejects `invalid_arguments`, starting nothing, for a text that is not an album tag. Binds nothing. |
| `tagLock()` | The mode of a media tag touched on a locked phone, `{ mode: "play" \| "unlock" }`: the string `tag_lock` of the player's SharedPreferences `erplibre_media_player`, `"play"` when none was stored or the value is unknown. Binds nothing. |
| `setTagLock({ mode })` | Stores that mode, which `MediaTagActivity` reads with the app closed. Rejects `invalid_arguments`, writing nothing, for a mode other than `"play"` or `"unlock"`. Binds nothing. |
| Event `positionSaved` | One entry of `positions()`, each time the service saves it while the app is connected to it; `positions()` reads the ones saved with the app closed. |
| Event `videoMode` | `{ mode, by }`: a mode the video window entered on a person's gesture: `full` by `tap` (a touch on the floating window, or TalkBack's full-screen action), `none` by `close` (its close button), the mode before full screen by `exit_full` (Back or the controls' full-screen button). |

The methods that reach the service (all but `volume`, `adjustVolume`, `positions`, `lastSession`, `mirrorLibrary`, `tagLock`, `setTagLock`, `startTagActivity` and the volume of `tagAction`) reject `unavailable` when it cannot be reached within 5 s.

### Session

- The plugin binds the service only for a command, or at `load()` and on
  resume when the service already runs (started by a headset's Play or
  Android's media card while the web view stayed alive); binding a
  running service starts nothing. Nothing in the plugin plays without
  `playAlbum` or `play`.
- `playAlbum` and `stop` go through the session's custom commands
  `PLAY_ALBUM` and `STOP`, whose argument is one JSON string under the key
  `json`; a failure carries its code under `code`. The service offers
  `PLAY_ALBUM` to the app's own uid only, and `STOP` to every controller
  Media3 trusts (the notification, the lock screen); it rejects the
  others. No controller may set the queue itself. `tagAction` sends `TAG`
  (`{ "text": … }`), offered to the app's own uid only like `PLAY_ALBUM`,
  and so is `TAG_CANCEL`, without argument, which supersedes a `TAG` whose
  answer is still pending so that its album never starts later; it never
  pauses or stops what plays.
- The controller is built for the main looper (`setApplicationLooper`) and
  every call on it runs there. A command waits for the connection without
  blocking that looper (a callback on the connection's future), with a
  5 s timeout after which a connection still pending is dropped. A
  disconnection releases the controller and sends `state` inactive; the
  next command or resume connects again. `handleOnDestroy` releases it.

### Resume

- The service keeps, in its own SharedPreferences `erplibre_media_player`
  (private, readable without the web view), the key `strings` (the
  mirrored texts), `last` (the last queue: album, file, position, shuffle,
  repeat, tags) and one `pos.<albumId>` per album (`{ rootId, file,
  positionMs, updatedAt }`). Nothing else: no token, server or note.
  `updatedAt` is the ISO time `Date.toISOString()` writes, so the app
  compares two saves as strings.
- Where an album resumes (`ResumePolicy`): in a file's first 3 s, its
  start; in its last 5 s, the start of the file the player plays next
  (in shuffle order when shuffle is on); when no file follows, nowhere:
  the album leaves a tombstone (`file` `null`, dated) and starts over,
  and the last queue points to its first file. An album that
  ends on its unreadable last file ends the same way.
- Saved on a pause, a change of file, every 10 s while playing, Stop,
  `dismiss`, a new album and the end of the service; each save is sent as
  `positionSaved` to the app only.
- With the app closed, a headset's Play (`PlayerButtonReceiver`, Media3's
  media button receiver) or Android's media card (the service also
  declares `android.media.browse.MediaBrowserService`) makes Media3 ask
  the service for the last queue (`onPlaybackResumption`): it is listed
  again through the library's URI guard, like `playAlbum`, so a stored
  queue never opens a file the guard refuses. These are the only starts
  without the app, and each is a gesture. The card resumes while Android
  still shows it once playback ends; after a reboot Android shows no card,
  as it asks one only of a `MediaLibraryService`, which this service is
  not.
- A headset's Play starts nothing without a last queue, nor when its
  root is no longer granted (then the notice below says so). A resume
  that fails once started (the folder moved or emptied) says so with the
  same notice; when a headset started the service, the notice is its
  foreground notification for a moment, then the service stops.
- An album tag plays its album in order, once (shuffle off, repeat off),
  and replaces what plays at once; the interrupted album keeps its place.
  « Continue » never starts before the tag's track: the album's saved
  place (or the queue's own place when it is the queued album) when it is
  at that track or after it, else that track from its start; a place
  whose file is gone from the folder starts at that track too. The queued
  album the tag names goes on as it is, so a second touch resumes. « Just
  this song » queues that file alone, the album's first when the tag names
  none (the service lists the album to know which, so that tag resumes
  too): it saves only the last queue (marked `single`, so a resume plays
  that song alone again, and the same tag resumes it after the app was
  closed) and never the album's position, which « Play » on the album
  page still resumes.
- When Android 12 or later refuses the foreground start of a resume (the
  app long in the background), a notice under id 9402, on the player's
  channel and in the app's language, says so; a tap opens the app.

### Video

- A video file shows in a Media3 `PlayerView` above the web view, which
  reads `content://` files of any size in place. Its host is kept at the
  web view's position and size, so it never covers the system bars or
  the cutout.
- Modes: `inline` over the player screen's 16:9 box, which the page sends
  at mount, after each render and on a scroll or a resize, so the video
  follows the box; `full` over the whole web view, with the player's
  controls, left by Back or the full-screen button; `floating`, a window
  45% of the short edge wide (25% once shrunk by its button, never under
  its two buttons' width), at the video's aspect, its close and shrink
  buttons in a bar above the video so the whole picture takes the finger,
  that starts at the top right (the bottom holds the mini-player), that
  the finger moves and that sticks to the nearer side on release; `none`,
  sound only.
- The app asks `floating` when a video plays away from the player screen,
  and never `full` by itself: only « Full screen » or a touch on the
  floating window opens it. The window's close button leaves only the
  sound for that item; the next video opens the window again.
- The video track is disabled while the mode is `none`, and while the app
  is stopped outside picture-in-picture, so a closed or hidden video plays
  as sound only. TalkBack reads the window as « Video window », with the
  actions full screen, move left, move right and shrink or enlarge; the
  labels follow the app's language, mirrored like the notification's.
  Over the player screen TalkBack reads the page's box and its button,
  not the native view; full screen hides the page beneath from it.
- Only the app's own controllers may set the video surface or the track
  selection: another app's controller, even a trusted one, cannot take
  the picture or turn a closed video's track back on.
- Picture-in-picture: while a video plays in a mode other than `none`,
  leaving the app keeps it in Android's floating picture, at the video's
  aspect (clamped to Android's 2.39:1 bounds), without controls or
  buttons. Android 12 and later enter it themselves from the activity's
  params, updated at each change of the player or of the mode; Android 8
  to 11 enter it from Home; below Android 8 there is none. The picture
  is not offered for a sound, a paused video or a closed window.
  Closing the picture (the PiP ends and the app stops, in either order)
  leaves the sound, as the window's close button does: the app hears
  `videoMode {mode: "none", by: "close"}` and keeps that item as sound
  when it comes back. Expanding the picture returns to the mode before.

### MediaTagActivity

- A card whose first record is of the external type `erplibre.ca:media`
  opens `MediaTagActivity`, never the app's main screen: no unlock, no web
  view, no « card received ». The activity is translucent, of alpha 0 and
  not touchable, in a task of its own and out of Recents; it runs the
  tag's action and finishes. Most phones read NFC tags only on an
  unlocked screen, so « app closed » means « phone unlocked » there;
  where the phone reads them locked, the activity shows over the lock
  screen, and the mode chosen in Options › Media library (`setTagLock`)
  decides, for every action of the tag. « Play without unlocking », the
  default, runs it and leaves the phone locked. « Ask to unlock » calls
  `requestDismissKeyguard` (Android 8 and later): a swipe-only lock goes
  at once, a PIN, pattern or password shows its prompt, and the tag runs
  only once the phone is unlocked; a cancelled prompt runs nothing and
  says nothing, an error says « Unlock the phone, then touch the tag
  again. » as a message, and so does Android 7, which cannot ask.
  The 8 s timeout starts when the tag runs, never while the prompt shows.
- It reads the intent through the launch guard of `NfcPlugin` (a fresh
  intent with the card's Tag, not replayed from Recents nor already
  handled), then only the first record, decoded as strict UTF-8 and parsed
  like `tagAction`'s text. Volume down and up step the music stream with
  Android's panel, without the service; next and previous with nothing
  running say « Nothing is playing. »; play/pause and an album go to the
  service's `TAG`, as `tagAction` sends it.
- Android 12 and later allow the player's foreground start only while the
  app has a visible activity, so after a success the activity stays
  1.5 s more. Without an answer within 8 s it sends `TAG_CANCEL`, so the
  album never starts later, and says that the tag could not start
  playback.
- An album not found, two albums of that name, folder access withdrawn or
  an unreadable tag are said by a notification on the player's channel
  (id 9403, in the app's language) whose tap opens the app; « Nothing is
  playing. » is a short message, and so is every notice while the app may
  not post notifications. Android hides a Toast behind the keyguard, so
  on a locked phone the activity shows the message itself, over the lock
  screen, for 3.5 s or until a tap. No permission is added: `NFC` and
  `FOREGROUND_SERVICE_MEDIA_PLAYBACK` are already there.

### MediaKeyActivity

- A Stream Deck album key pressed while the app is hidden (phone locked,
  or another app in front) and the player not playing goes through
  `startTagActivity` to `MediaKeyActivity`, a subclass of
  `MediaTagActivity` that takes its tag from the app instead of a card:
  the same transparent window over the lock screen, the same mode of
  Options › Media library for a locked phone, the same route, timeout and
  notices. It is not exported and has no intent-filter, so no other app
  can hand it a tag. It reads only its two extras, the tag text through
  `MediaTag.parse`, and runs an album only. A token, checked first, ties
  it to the plugin's call: an activity Android starts after the 1.5 s
  wait finishes at once, since the app has then sent the album through
  `tagAction`. With the Stream Deck option « A deck key press turns the
  phone's screen on » on, it also turns the screen on, except while the
  deck stays lit for music (Options › Sleep), where the phone stays
  asleep and the album starts behind the lock screen
  (`DeckPowerOptions.albumKeyTurnsScreenOn`). A playing player, or a
  visible page, keeps `tagAction`.

## MediaImportPlugin

**Files:**
- TS bridge: `src/plugins/mediaImportPlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/media/MediaImportPlugin.java`
- Writing into an album folder: `AlbumWriter.java`, in the same folder
- Share entry: `MediaShareActivity.java`, in the same folder
- Pure, testable rules: `ShareStreams.java` (which shared streams pass),
  `ImportCopy.java` (the byte copy and its bounds),
  `MediaSniff.java` (the type read from the first bytes), `ImportNames.java`
  (names), `ImportLimits.java` (limits), `FreeSpace.java` (where the free
  space is read)

**Registration name:** `MediaImport`.

Copies audio and video files chosen on the phone, or shared by another
app, into an album folder of a library root the app may write, natively
and in a stream: a file is never held whole in memory.

### API

| Method | Description |
|--------|-------------|
| `pickFiles()` | Opens `ACTION_OPEN_DOCUMENT` for openable `audio/*` and `video/*`, several files at once, and resolves `{ source: { sourceId, files: [{ index, name, size, mime }] } }`, or `{ source: null }` when the picker is closed. `sourceId` is `pick-` and 16 hex digits; `name` is cleaned by `ImportNames.clean` (`media` when nothing is left), `size` is `null` when the provider does not say. Rejects `no_picker` when no picker exists. |
| `freeSpace({ rootUri })` | Resolves `{ bytes }`, the free space of the root's volume, `null` when unknown. Rejects `uri_not_allowed` for a root not held with write. |
| `importFiles({ importId, sourceId, indexes?, target })` | Copies the source's files (all, or those of `indexes`) in index order into `target`, `{ rootUri, relPath }` (an album, `""` for the root itself) or `{ rootUri, newAlbum }` (a folder at the root's top), and resolves `{ importId, relPath, createdFolder, saved: [{ index, name, savedAs, size }], skipped: [{ index, name, reason }], cancelled }`. Rejects `invalid_arguments`, `unknown_source`, `uri_not_allowed`, `folder_invalid`, `busy` (another import runs), `denied` (grant withdrawn), `gone` (album or root no longer there), `failed`; the source is then kept. |
| `cancelImport({ importId })` | The import stops at its next buffer: the file being copied is skipped `cancelled`, the rest are not tried, and the answer has `cancelled: true`. An unknown `importId` is no error. |
| `forgetSource({ sourceId })` | Forgets the source and its URIs. An unknown one is no error. |
| `takePendingShare()` | Resolves `{ share: { sourceId, files, dropped } }` for the share not yet taken (`sourceId` is `share-` and 16 hex digits, `files` as for `pickFiles`, `dropped` the files left out past 500), once; `{ share: null }` when there is none or its source is gone. |
| Event `importProgress` | `{ importId, index, count, name, bytes, size, doneBytes, batchBytes }`: the file's source index, the files of the import, the file's bytes written and announced size, the import's bytes written and announced total (`null` when a size is unknown); at most every 250 ms and once at each file's end. |
| Event `mediaShare` | `{ sourceId, count, dropped }`: a share is ready, retained until a listener exists (the app adds it once unlocked); the app then opens `/media/import/share`, or reloads that screen when it shows. |

Skip reasons: `not_media` (the first bytes are no audio or video format
the library plays), `type_mismatch` (the extension contradicts the bytes),
`name_taken` (every suffix up to « (999) » taken), `too_large` (over 4 GiB
− 1), `batch_full` (16 GiB or 500 files reached), `no_space` (512 MiB would
no longer be free, or the storage reports itself full), `unreadable`,
`gone`, `write_failed`, `cancelled`.

### What JavaScript may name

The plugin reads and writes with the app's identity, so JavaScript never
passes a file's URI:

- a source is a `sourceId` the plugin made; the picked URIs stay native,
  read under the picker's temporary grant and never persisted. At most 4
  sources are kept, the oldest dropped; one is forgotten when its import
  resolves;
- a target's `rootUri` must be a tree of a persisted grant that holds read
  and write (`MediaUris` over those grants only): a read-only root and the
  « All phone media » source are refused `uri_not_allowed`. `relPath` is
  resolved as the scan named it (`FolderPath`); a `newAlbum` name passes
  `ImportNames.folderName` (empty, over 240 UTF-8 bytes, a leading dot, or
  one of `" * / : < > ? \ |` is refused `folder_invalid`, never changed).
  A child folder of that exact name is reused, else one of the same name
  compared without case, else the folder is created.

### Writing a file

- The head (512 bytes) is read and checked before anything is created:
  type by `MediaSniff`, name by `ImportNames.typed` (a name without a media
  extension gets the sniffed one), then a free name by `ImportNames.unique`
  against the folder's names, compared without case: a taken name gets
  « (2) », « (3) »…, never overwritten.
- Each file is written to a hidden part file, `.erplibre-part-` and 16 hex
  digits, created as `application/octet-stream`, then renamed to its name
  once flushed and synced. A provider that cannot rename gets the final
  name directly. Any failure or cancel deletes what was created, so a
  partial file is never visible. Part files over 24 h old in a folder
  written into are leftovers of a copy the process did not survive, and
  are deleted.
- The bounds of each file are checked from its announced size before it is
  opened, then on the bytes written, before each 64 KiB buffer: 4 GiB − 1
  per file, 16 GiB and 500 files per import, and 512 MiB left free, read
  on the descriptor of the part being written (`fstatvfs`) when it is a
  regular file. The free space shown comes from `StatFs` on the volume of
  an `ExternalStorageProvider` tree, else from the provider's roots table,
  which `ExternalStorageProvider` refuses to the app.
- A new album folder the import saved nothing into is deleted at its end.
- Copies run one at a time on a thread of their own, names and free space
  on another. `handleOnDestroy` cancels the import and stops both threads.

### MediaShareActivity

- « ERPLibre — media library » in Android's share menu: `SEND` and
  `SEND_MULTIPLE` of `audio/*` and `video/*` reach this translucent
  activity, in a task of its own and out of Recents, never `MainActivity`
  and never the note share (`CustomSendIntentActivity` keeps `text/plain`,
  `image/*` and `video/*`, one file at a time). No permission is added.
- It reads `EXTRA_STREAM` (else the ClipData), inside one catch: the
  extras come from the sender. Each stream is re-parsed from its string
  (`Uri.parse(raw.toString())`), since a parcelled `Uri` may name another
  provider in its parts than in its string; that URI is the one checked,
  forwarded and opened. A stream is kept when the ClipData carries it (the
  sender's read grant covers the ClipData only) and `ShareStreams.accepted`
  takes it: a `content` URI under `FLAG_GRANT_READ_URI_PERMISSION`, from
  neither the app's own providers nor those of contacts, call log,
  messages, calendar or settings. At most 500 are kept, the rest counted.
  Nothing kept: « No readable audio or video file in this share. », then
  it finishes.
- It forwards the kept URIs to `MainActivity` in an explicit intent of the
  app's own action `ca.erplibre.home.action.MEDIA_SHARE`, as ClipData with
  the read grant, which then belongs to `MainActivity` and outlives this
  activity, plus a secret of the running process (`ShareNonce`). The
  plugin ignores that action without the secret, so another app starting
  `MainActivity` with it opens nothing, skips an intent relaunched from
  Recents or already taken, and checks each URI again. The files then go
  through the import screen and `importFiles` like picked ones, their
  bytes checked by `MediaSniff`.

## MediaDropPlugin

**Files:**
- TS bridge: `src/plugins/mediaDropPlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/media/MediaDropPlugin.java`
- Server, absent from a `-PnoMediaDrop` build:
  `android/app/src/mediadrop/java/ca/erplibre/home/media/` (`DropServers`,
  `DropServer`, `DropHttp`, `DropAuth`, `DropPage`, `SelfSignedCert`,
  `Der`, `DropTls`); that build compiles the stub
  `src/nomediadrop/java/ca/erplibre/home/media/DropServers.java`, which
  opens nothing
- Photo album: `PhotoSink`, `PhotoWriter`, `PhotoKinds` (pure) and
  `MediaStorePhotos` in `android/app/src/main/java/ca/erplibre/home/media/`
- Screen: `src/components/media/drop/media_drop_component.ts`, its texts
  in `src/services/media/mediaDrop.ts`

**Registration name:** `MediaDrop`.

Opens, by hand and for one album, a temporary HTTPS page on the phone's
Wi-Fi address, through which a computer's browser sends audio and video
files to a music or video album, or photos to the phone's photo album
« Pictures/ERPLibre ». Each upload goes through the checks of a phone
import (`AlbumWriter`, or `PhotoWriter` for photos); nothing else is
stored.

The photo album takes JPEG, PNG, WebP, HEIC/HEIF and GIF, recognised by
their first bytes (`MediaSniff.image`), never by the name; a music album
refuses a photo and the photo album refuses audio and video. From Android
10 a photo is a MediaStore row of the app's own (`RELATIVE_PATH`
`Pictures/ERPLibre/`), written while pending and published once synced: no
permission. On Android 7 to 9 it is a file of the public Pictures folder,
which needs `WRITE_EXTERNAL_STORAGE`, asked by `start` before the page
opens.

### API

| Method | Description |
|--------|-------------|
| `available()` | Resolves `{ available }`: `false` in a `-PnoMediaDrop` build, whose screen then says « Removed from this build ». |
| `start({ target, lang })` | Opens the page for `target`: `{ photos: true }` for the photo album, else a music or video album checked as for `importFiles` (`{ rootUri, relPath }` or `{ rootUri, newAlbum }`); its texts in `lang` (`fr` or `en`). Resolves `{ url, code, fingerprint, ssid, album, relPath, kind, closesAt, maxFileBytes, maxBatchBytes, freeBytes, vpn }`: `url` is `https://<Wi-Fi IPv4>:<port>/`, `code` the 6 digits, `fingerprint` the SHA-256 of the served certificate in colon hex, `ssid` `null` when Android hides it, `relPath` the album folder (a new album's as created or reused, `Pictures/ERPLibre` for photos), `kind` `media` or `photos`, `closesAt` the wall-clock ms of the closing without an upload, `freeBytes` `null` when unknown, `vpn` `true` when a VPN runs. Rejects `removed`, `not_wifi`, `uri_not_allowed`, `folder_invalid`, `denied`, `gone`, `busy` (a page is open), `storage_denied` (photos, Android 9 or older), `invalid_arguments`, `failed`. |
| `stop()` | Closes the page (`closed_by_phone`); none open is no error. |
| Event `dropState` | `{ state, name?, savedAs?, bytes?, size?, reason?, received, closesAt }`, `received` counting the files saved: `waiting`, `connected` (the code was typed), `receiving` (at most every 250 ms), `saved`, `refused` (`reason`: a skip reason of `importFiles`, `not_image`, `name_invalid` or `cut`), then `stopped` once, last, with its reason. |

Stop reasons: `closed_by_phone` (« Stop » or the screen left),
`closed_by_page` (« Finish » on the computer), `left_app` (the app left the
foreground: Home, another app, the power button), `idle` (10 minutes
without a login or an upload byte), `too_many_codes`, `wifi_lost` (the
network is lost or loses the address), `failed`.

### HTTP routes

| Route | Answers |
|-------|---------|
| `GET /`, `/drop.js`, `/drop.css` | The page, its script and its style: no inline script or style, no external resource. |
| `POST /api/login` `{ "code" }` | `200 { token, album, kind, extensions, maxFileBytes, maxBatchBytes, freeBytes }`, `kind` and `extensions` setting what the page offers and checks; `401 wrong_code` with `left`, after 1 s; `429 locked` at the fifth wrong code, which closes the page; `409 busy` once the code is spent; `415 unsupported_media_type` without a JSON content type, before any attempt is counted. |
| `GET /api/state` | `200 { album, freeBytes, receivedBytes, files, closesInMs }`. |
| `PUT /api/files/<name>` | `201 { name, size }`, the name saved. Before the body: `411 length_required` (no `Content-Length`, or `Transfer-Encoding`), `400 name_invalid`, `415 not_media` or `not_image` (extension), `413 too_large`, `batch_full` or `no_space`, `409 busy` (one upload at a time). While it streams: `415 not_media`, `not_image` or `type_mismatch` (first bytes); a body cut short deletes its part and answers nothing. |
| `POST /api/close` | `200 {}`, then the page closes. |

Any other path answers `404 not_found`, another method `405
method_not_allowed`, a malformed request `400 bad_request`, a request
without the session token `401 unauthorized`.

Limits: 4 GiB − 1 per file, 16 GiB and 500 files per opening, 512 MiB
always left free.

### Security choices

- Opened only by a tap, on a Wi-Fi network with an IPv4 address, and
  bound to that address only, never `0.0.0.0`: port 8743, else one the
  system picks. A VPN opens the page all the same, with a warning: the
  VPN, above all one that blocks connections outside it, may keep the
  computer from reaching the address.
- A certificate per opening, EC P-256, for the Wi-Fi address, its key in
  memory only; TLS 1.2 and 1.3. The browser warns about an unknown
  certificate: the person compares its fingerprint with the one on the
  phone before going on.
- The code is spent by the first login, which opens the only session; from
  then on only that computer's address is served, any other connection
  closed at once. Five wrong codes close the page. The QR code carries the
  address only, never the code.
- The `Host` header must name the address and port (`421 misdirected`
  otherwise, against a DNS rebinding); under `/api/`, an `Origin` or
  `Sec-Fetch-Site` naming another site is refused (`403
  forbidden_origin`) before the body.
- 10 s for the TLS handshake, the request head and the login body; at most
  16 connections, 4 per address, 8 handlers.
- Every answer carries a strict `Content-Security-Policy`, `nosniff`,
  `no-referrer`, `no-store` and `Cross-Origin-Resource-Policy:
  same-origin`, and never an `Access-Control-*` header.
- The page closes after 10 minutes without a login or an upload byte, when
  its screen or the app is left, when the Wi-Fi is lost, and when the
  plugin is destroyed. The phone's screen stays on while it is open; a
  keep-awake set by the person is left as it was.

## ReceivedPhotosPlugin

**Files:**
- TS bridge: `src/plugins/receivedPhotosPlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/media/ReceivedPhotosPlugin.java`,
  its query in `ReceivedPhotosQuery.java` (pure)
- Screen: `src/components/applications/gallery/applications_gallery_component.ts`,
  « Ajouter à une note » in `src/services/gallery/receivedPhotos.ts`

**Registration name:** `ReceivedPhotos`.

Lists the photos of the phone's photo album « Pictures/ERPLibre » (the
drop page's photo target), for the gallery's « Received photos ». From
Android 10 it selects the rows the app wrote itself, by `RELATIVE_PATH`
and `OWNER_PACKAGE_NAME`: MediaStore shows an app its own rows without
any permission, and `READ_MEDIA_IMAGES` is neither declared nor asked.
Below Android 10, MediaStore records no owner: it reads the folder by
path, which the storage grant the photos were written with allows, and
lists every image in it, whoever put it there; without the grant the list
is empty. A reinstalled app no longer owns the rows it wrote before, which
then stop being listed.

| Method | Description |
|--------|-------------|
| `list()` | Resolves `{ photos: [{ id, uri, name, mimeType, size, addedAt, modifiedAt, width, height }] }`, newest first, at most 2000: `uri` the row's `content://` URI, dates in ms, `size`, `width` and `height` `null` when unknown. A provider that refuses the query answers an empty list. |

## MediaSyncPlugin

**Files:**
- TS bridge: `src/plugins/mediaSyncPlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/media/MediaSyncPlugin.java`,
  its argument checks in `MediaSyncArgs.java`, the queue and the key in
  `TransferQueue.java`, `TransferJob.java`, `TransferKeys.java`
- Engines and service, absent from a `-PnoMediaOdoo` build:
  `android/app/src/mediaodoo/java/ca/erplibre/home/media/`
  (`MediaTransfers`, `MediaTransferService`, `TransferRunner`,
  `ChunkUploader`, `RangeDownloader`, `MediaRpc`, `SafTransferEnv`); that
  build compiles the stub `src/nomediaodoo/java/ca/erplibre/home/media/MediaTransfers.java`

**Registration name:** `MediaSync`.

Sends library albums to the paired Odoo (`erplibre_mobile_media`) and
downloads Odoo albums into a library folder, one file at a time, in the
`dataSync` foreground service `MediaTransferService`. The queue of
per-file jobs (`media_transfers.json` in the app's files) survives a kill
and holds no secret.

### API

| Method | Description |
|--------|-------------|
| `available()` | Resolves `{ available }`: `false` in a `-PnoMediaOdoo` build. |
| `setStrings({ strings })` | The service's texts (`TransferStrings` keys), kept for a service running without the WebView. |
| `setServer({ server, url, username, db, uid, key, deviceUuid, allowHttp, allowMetered })` | Hands a server's pairing key, in memory only, and lifts its `key_needed` stop. `server` must be the sync configuration id `url|username|db`, its URL as the app stored it and normalizing to `url`, `url` normalized (a scheme, no trailing slash) and `uid > 0`, else `invalid_arguments` and nothing is kept. |
| `forgetServer({ server })` | Drops that key from memory. |
| `enqueueUpload({ batchId, server, albumId, albumName, localAlbumId, files })` | One job per `{ uri, name, size, mtime, sha256, meta }`; each `uri` must be one the library may read now (`uri_not_allowed`). `size` `null` is measured and `sha256` `null` computed natively. Resolves `{ jobIds, started }`, `started` `false` when Android refused the service now. |
| `enqueueDownload({ batchId, server, albumId, albumName, rootUri, folder, files })` | `rootUri` a tree held with write, `folder` `{ relPath }` or `{ newAlbum }` (checked as an import's, `folder_invalid`), each file `{ trackId, name, size, sha256 }` checked natively: a plain media name the import keeps as it is, not hidden, not `.erplibre-…`, a size up to 4 GiB − 1 and a SHA-256 in lower hex (`invalid_arguments`). |
| `jobs({ batchId? })` | Resolves `{ jobs }`, each `{ id, batchId, direction, server, albumId, albumName, localAlbumId, name, uri, size, mtime, confirmed, state, reason, trackId, savedName, relPath, sha256, upload, processed, extra, updatedAt }`. |
| `pause({ batchId? })`, `resume({ server?, batchId?, automatic? })`, `cancel({ batchId?, jobId? })`, `retry({ batchId })`, `clearFinished({ batchId })` | Controls; a cancel queues the `mobile_abort` of an open upload and deletes the part of a download not done, and so does `clearFinished` for a finished one. A part stays as long as its job is in the queue, a failed one included, so a retry resumes it. A control starts the service only when a job can then run, a verifying file is due within 10 min or an abort waits; returning to the app with only stopped jobs starts nothing. An automatic resume requeues `interrupted`, `time_limit`, `waiting_network`, and `key_needed` of a server whose key is in memory; a resume by hand also `paused`, `no_space`, `denied`; a retry also the failures a retry may cure. |
| `markProcessed({ jobIds })` | Finished jobs JavaScript has reconciled. |
| `hashFiles({ hashId, files })`, `cancelHash({ hashId })` | The SHA-256 of library files, read natively in 64 KiB buffers on a thread of its own: `{ hashes: [{ uri, sha256, error }] }`, `error` `gone`, `denied`, `uri_not_allowed`, `cancelled` or `failed`. |
| `deleteLocal({ uri })` | Deletes one media document of a tree held with write, never the tree, never a folder, after the person confirmed it. |
| Events | `transferProgress { jobId, batchId, server, albumId, state, name, confirmed, size, done, total }` (at most every 250 ms per job), `transferState { jobId, batchId, albumId, localAlbumId, direction, state, reason, trackId, savedName, relPath, extra }`, `keyNeeded { server, reason }` (`missing` or `refused`, kept until a listener takes it), `batchDone { batchId, direction, server, albumId, done, skipped, failed }`, `hashed { localAlbumId, name, uri, size, mtime, sha256 }`, `hashProgress { hashId, index, bytes, size }`. |

Rejections: `removed` (every method but `available` in a `-PnoMediaOdoo`
build), `invalid_arguments`, `uri_not_allowed`, `folder_invalid`,
`queue_full` (5000 jobs), `failed`.

Job states: `queued`, `running`, `interrupted`, `paused`,
`waiting_network`, `key_needed`, `no_space`, `quota_exceeded`,
`server_full`, `denied`, `time_limit`, `verifying`, `done`, `skipped`,
`failed`. `key_needed`, `quota_exceeded`, `server_full` and a `failed`
`no_route`, `database_mismatch` or `http_refused` stop every job of that
server; the others go on. A key handed again lifts only a stop by the key;
the other stops last until a retry. The service posts a notice for a stop
a job reaches while it runs, not for one already held when it started.

### Security choices

- The pairing key lives in native memory only: never in a file, a
  preference, a log, an exception message or a job. A killed process loses
  it, and the app hands it again at its next start.
- Every call to Odoo uses the key (`Authorization: Bearer` on the
  `erplibre_mobile_media/api/` routes, `/jsonrpc execute_kw` for the
  methods): no session cookie, no redirect followed, `http://` refused
  unless `allowHttp`.
- A status means a contract code only when its body is JSON with an
  `error` string: a 404 or 409 that is not JSON is `no_route` and keeps a
  download's part.
- A download is renamed into the album only once its SHA-256 matches and
  its first bytes are of its kind, under its exact name: a taken name is a
  conflict, never a suffix.

<!-- [fr] -->

## NoteSharePlugin

**Fichiers :**
- Pont TS : `src/plugins/noteSharePlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/share/NoteSharePlugin.java`
- Écriture du zip, pure et testable : `android/app/src/main/java/ca/erplibre/home/share/NoteZip.java`
- Appelant : la fenêtre de partage d'une note, mode « Archive .zip »

**Nom d'enregistrement :** `NoteShare`.

Écrit le zip d'une note partagée en natif, en flux : une vidéo de plusieurs
centaines de Mo ne passe jamais par la WebView, ni entière ni en base64.

### API

| Méthode | Description |
|---------|-------------|
| `zip({ id, out, files, texts })` | Écrit `texts` (`{ name, text }`, en UTF-8, compressés) puis `files` (`{ path, name }`, `path` absolu, lu en place par un tampon de 64 Kio, stocké sans compression) et rend `{ path, bytes }`. `out` commence par le chemin absolu de `cache/share/` ; la suite est le nom voulu, nettoyé par `NoteZip.safeFileName`, si bien que `path` est le fichier réellement écrit et ne sort jamais de `cache/share/`. Un `id` déjà en cours est refusé (« id in use »). |
| `cancel({ id })` | Le zip s'arrête au tampon suivant, supprime son fichier partiel et rejette avec le code `CANCELLED`. Un `id` inconnu n'est pas une erreur. |
| `print({ html, title })` | Rend le document HTML complet `html` dans un `WebView` hors écran (accès aux fichiers actif, donc les images `file://` se chargent) et, la page chargée, remet son adaptateur d'impression au `PrintManager` d'Android : le dialogue d'impression s'ouvre, pour imprimer ou enregistrer en PDF. Le travail s'appelle `safeFileName(title)`. Résout quand le dialogue est lancé. |
| Événement `noteShareProgress` | `{ id, done, total }` en octets sur les textes et les fichiers, au plus toutes les 250 ms par zip. |

### Fonctionnement

- Le zip tourne sur un fil de travail ; son `id` est réservé d'abord sur le
  fil du pont, si bien qu'un `cancel()` envoyé avant que le fil ne démarre
  l'arrête quand même.
- Tout échec (une source absente, un disque plein) supprime aussi le zip
  partiel.
- `safeFileName` remplace `/ \ : * ? " < > |` et les caractères de contrôle
  par `_`, réduit chaque suite d'espaces à une seule, retire ceux des bouts,
  coupe à 80 caractères sans séparer une paire de substitution, et rend
  `note` pour un titre vide.
- Le fichier est partagé depuis `cache/share/`, que l'entrée `cache-path`
  existante de `file_paths.xml` couvre déjà ; seul ce dossier est vidé, au
  partage suivant et au démarrage.
- `print` s'exécute sur le fil UI. Le `WebView` est tenu dans un ensemble
  jusqu'au `onFinish` de l'adaptateur d'impression (un adaptateur enveloppe),
  puis détruit ; un échec avant le dialogue le détruit aussitôt.
  `handleOnDestroy` libère ceux qui restent.
- `handleOnDestroy` arrête le fil de travail (`shutdownNow`).

## MediaLibraryPlugin

**Fichiers :**
- Pont TS : `src/plugins/mediaLibraryPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/media/MediaLibraryPlugin.java`
- Drapeaux de l'autorisation, purs et testables : `android/app/src/main/java/ca/erplibre/home/media/TreeGrant.java`
- Règles du balayage, pures et testables : `NaturalOrder.java` (ordre des
  fichiers), `MediaKinds.java` (audio, vidéo ou ni l'un ni l'autre),
  `TreeWalk.java` (le parcours), `MediaTags.java`, `MediaCovers.java`, dans
  le même dossier ; `DocumentsChildren.java` liste un dossier par
  `DocumentsContract`
- Garde des URI ouverts, pure et testable : `MediaUris.java`
- Source « Tous les médias du téléphone » : `MediaAccess.java` (alias des
  permissions selon la version d'Android), `MediaStoreFolders.java` (lignes
  groupées en dossiers, pur et testable), `MediaStoreQuery.java` (la
  requête de l'index des médias)

**Nom d'enregistrement :** `MediaLibrary`.

Tient les racines de la bibliothèque média : des arborescences choisies
dans le sélecteur de dossiers d'Android, lues en place, jamais recopiées.

### API

| Méthode | Description |
|---------|-------------|
| `pickRoot()` | Ouvre `ACTION_OPEN_DOCUMENT_TREE`, dossiers locaux seulement (`EXTRA_LOCAL_ONLY` : la mémoire du téléphone, une carte SD, une clé USB), et rend `{ root: { uri, name, writable } }`, ou `{ root: null }` quand le sélecteur est fermé. `uri` est l'URI d'arbre tel que l'autorisation le tient ; `name` est le nom affiché du dossier. Rejette avec le code `no_picker` quand aucun sélecteur n'existe, `not_persisted` quand aucune autorisation de lecture ne peut être gardée. |
| `releaseRoot({ uri })` | Rend l'autorisation de l'arbre, lecture et écriture. Une autorisation non détenue n'est pas une erreur ; un `uri` absent est refusé (« uri is required »). |
| `scan({ scanId, source: "saf", uri })` | Parcourt l'arbre une fois et rend `{ folders: [{ relPath, name, coverUri, coverModified, files: [{ name, uri, kind, mime, size, lastModified, tags: null }] }], skipped }` : les dossiers qui contiennent de l'audio ou de la vidéo, en ordre naturel de `relPath` (noms affichés joints par `/`, `""` pour la racine), leurs fichiers dans l'ordre des fichiers, `coverUri` l'image la mieux classée du dossier. `skipped` compte les sous-dossiers et les noms listés deux fois laissés de côté. Rejette avec le code `denied` (autorisation retirée), `gone` (arbre déplacé ou supprimé, volume débranché), aussi quand la racine se perd pendant le parcours, `cancelled`, `busy` (un autre balayage tourne), `invalid_arguments`, `uri_not_allowed` (`uri` n'est pas un arbre dont l'appli détient l'autorisation), `failed` (tout le reste, une liste encore en chargement comprise). |
| `scan({ scanId, source: "mediastore" })` | Lit l'index des médias d'Android, la collection audio quand son genre est autorisé, puis la vidéo, et rend `{ folders, skipped, kinds }`, `kinds` valant `{ audio, video }`, les collections lues : chaque dossier du téléphone qui contient de l'audio ou de la vidéo, Téléchargements compris, chaque fichier avec ses `tags` (`{ durationMs, title, artist, album }`, le `<unknown>` de MediaStore lu comme `null`) et pour `uri` un élément `content://media/` ; `coverUri` vaut toujours `null` (aucune permission d'image), `skipped` vaut 0. Le `relPath` d'un dossier est `RELATIVE_PATH` (Android 10 et suivants), précédé du volume hors du stockage principal, sinon le dossier de `DATA` sous le stockage principal. Rejette `denied` quand aucun des deux genres n'est autorisé ou que la requête est refusée, `failed` quand le fournisseur ne rend aucun curseur : l'index est alors gardé. La bibliothèque garde les pistes d'un genre non lu et marque la source `denied` : une seule permission retirée ne vide aucun album. |
| `mediaAccess()` | Rend `{ audio, video }` : l'état (`granted`, `denied`, `prompt`, `prompt-with-rationale`) de la permission qui lit chaque genre, `READ_MEDIA_AUDIO` et `READ_MEDIA_VIDEO` depuis Android 13, `READ_EXTERNAL_STORAGE` pour les deux avant. Ne demande rien. |
| `requestMediaAccess()` | Demande ces permissions en une requête (deux boîtes de dialogue depuis Android 13, une avant), puis rend comme `mediaAccess()`. Appelée seulement quand la personne active « Tous les médias du téléphone ». |
| `cancelScan({ scanId })` | Le balayage en cours rejette `cancelled` avant son dossier suivant (avant sa ligne suivante de l'index des médias pour `mediastore`). Un `scanId` inconnu n'est pas une erreur. |
| `readTags({ uris })` | Rend `{ tags: [{ uri, ok, durationMs, title, artist, album }] }`, un par URI dans l'ordre, lus par `MediaMetadataRetriever` (artiste, sinon artiste de l'album) ; un tag vide vaut `null`, un fichier illisible `ok: false`, un URI refusé `ok: false` avec `error: "uri_not_allowed"`. |
| `makeCover({ albumId, coverUri, trackUris })` | Écrit la pochette de l'album depuis `coverUri`, sinon depuis l'image intégrée du premier des trois premiers `trackUris` qui en a une, et rend `{ uri }` (son URL `file://`), ou `{ uri: null }` quand aucune image ne se décode, l'ancienne pochette de l'album étant alors supprimée. Une source illisible, ou une écriture qui échoue, garde l'ancienne pochette et la rend (`null` s'il n'y en a pas). L'URL est la même à chaque réécriture : un affichage qui doit montrer une nouvelle pochette y ajoute une version à lui (par exemple `?v=` et le `updatedAt` de l'album). Rejette avec le code `invalid_id` pour un id qui n'est pas 24 hexadécimaux minuscules, `uri_not_allowed` quand `coverUri` ou l'un des `trackUris` est refusé, « no storage » sans dossier de fichiers externe. |
| `deleteCovers({ keep })` | Supprime chaque fichier de pochette (et tout `.part` laissé par une écriture interrompue) dont l'id d'album n'est pas dans `keep` et rend `{ deleted }`. Un `keep` absent est refusé plutôt que lu comme une liste vide. |
| Événement `scanProgress` | `{ scanId, folders, files }` : dossiers listés et fichiers vus, au plus toutes les 250 ms. |

### Autorisations

- Le sélecteur reçoit `TreeGrant.ASK` : lecture, écriture, persistance et
  préfixe (195). Les modes lecture et écriture de la réponse sont pris de
  façon persistante ; un fournisseur qui refuse l'écriture laisse une
  racine en lecture seule (`writable: false`), un qui refuse la lecture
  rejette `not_persisted`.
- Le nom est lu sur un fil à part ; un échec après l'autorisation la rend,
  si bien que la couche web ne reçoit jamais un URI que l'appli ne garde
  pas.
- `releaseUnusedGrants`, au démarrage, rend chaque autorisation persistante
  qu'aucune note ne référence, sauf les racines de la bibliothèque, lues
  dans l'index (`MediaLibraryStore.safRootUris`) ; une liste de racines
  illisible ne rend rien.
- `handleOnDestroy` lève le drapeau d'annulation de chaque balayage et
  arrête les fils (`shutdownNow`).

### URI ouverts

Le greffon lit sous l'identité de l'appli : il n'ouvre un URI venu de la
couche web que si l'autorisation donnée par la personne le couvre déjà
(`MediaUris`) :

- un arbre tenu par une autorisation de lecture persistante, pour `scan`,
  ou un document de cet arbre (`content://<autorité>/tree/<id>/document/<id>`)
  pour `readTags` et `makeCover` ; que le document soit sous l'arbre, le
  fournisseur le vérifie lui-même (`isChildDocument`), sur chaque URI
  d'arbre ;
- un élément de l'index des médias d'Android
  (`content://media/external/audio/media/<n>`, ou `video`), seulement pour
  un genre dont la permission est accordée.

Tout le reste est refusé avec `uri_not_allowed` : `file:`, `http(s):`,
`android.resource:`, une autorisation sur un seul document, un arbre non
tenu, une requête ou un fragment, et toute autorité du paquet de l'appli
(son FileProvider). La bibliothèque lit une racine ainsi refusée comme
`denied`.

### Limites

- Les dossiers à plus de 24 niveaux sous la racine ne sont pas ouverts ;
  chacun compte dans `skipped`, comme un sous-dossier qui ne se liste pas.
  Seule la liste de la racine elle-même décide `denied` ou `gone`, et un
  sous-dossier illisible ne coûte que lui-même. Après l'échec d'un
  sous-dossier, la racine est listée une fois de plus à la fin : un volume
  débranché ou une autorisation retirée pendant le parcours le fait
  échouer plutôt que de rendre une racine vidée.
- Un nom qu'un dossier liste deux fois garde sa première entrée (dossiers
  et fichiers à part) ; les autres comptent dans `skipped`.
- Les noms qui commencent par un point (fichiers et dossiers) ne sont
  jamais lus. Les listes de lecture (`m3u`, `m3u8`, `pls`, `cue`) ne sont
  pas des médias.
- Une liste que le fournisseur marque encore en chargement
  (`EXTRA_LOADING`) n'est jamais prise pour complète : un sous-dossier est
  sauté, une racine échoue.
- Un balayage à la fois, sur un fil à lui ; les tags et les pochettes sur
  deux autres.
- Les pochettes sont en JPEG, qualité 80, grand côté 512 px, écrites dans
  `media_covers/<albumId>.jpg` sous `getExternalFilesDir(null)` par
  `NoteFilePaths.copyTarget`, par `<albumId>.jpg.part` renommé une fois
  complet. Une image transparente est posée sur du blanc ; l'orientation
  EXIF la redresse. L'image du dossier est prise par rang :
  `cover`, `folder`, `front`, chacun en `.jpg`, `.jpeg`, `.png`, casse
  ignorée.

## MediaPlayerPlugin

**Fichiers :**
- Pont TS : `src/plugins/mediaPlayerPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/media/MediaPlayerPlugin.java`
- Pas du volume, pur et testable : `android/app/src/main/java/ca/erplibre/home/media/VolumeStep.java`
- Le service qu'il pilote : `MediaPlaybackService.java`, dans le même dossier
- Reprise, pure et testable : `ResumePolicy.java`, `ResumeStore.java`, `LastSession.java`, `IsoTime.java` ; le récepteur des boutons média `PlayerButtonReceiver.java`, même dossier
- Vidéo : `VideoOverlay.java`, avec `FloatSnap.java` et `OverlayRect.java` purs et testables, même dossier ; les proportions de la fenêtre `android/app/src/main/java/ca/erplibre/home/PipAspect.java` ; la place `src/services/media/videoPlacement.ts`
- Image dans l'image : `PipControl.java`, `PipExit.java` (pur et testable), même dossier ; `MainActivity.java` lui passe Accueil et chaque changement d'image dans l'image
- Copie de la bibliothèque pour les tags média : `LibraryMirror.java`, `TagAlbumResolver.java` (purs et testables), même dossier ; `src/services/media/libraryMirror.ts`
- Actions des tags média : `MediaTag.java` (le format), `TagRoute.java` (où va chaque action), purs et testables, même dossier
- Appelant : `src/services/media/mediaPlayerService.ts` (`env.mediaPlayer`)

**Nom d'enregistrement :** `MediaPlayer`.

Pilote le lecteur de la bibliothèque média, `MediaPlaybackService`
(Media3, un service de premier plan de type `mediaPlayback` avec sa
notification média), par un `MediaController` de Media3.

### API

| Méthode | Description |
|---------|-------------|
| `state()` | Résout `{ active, playing, buffering, album, index, count, item, positionMs, at, shuffle, repeat }`. `active` est vrai tant qu'une file joue ou va jouer (des éléments, en chargement ou prête) : faux après Arrêter, à la fin d'un album et sans service. `album` vaut `{ albumId, albumName, rootId, rootKind, rootUri, relPath }` ou `null` ; `item` vaut `{ fileName, title, artist, kind, durationMs }` (`title` le tag, sinon le nom du fichier sans extension ; `durationMs` `null` tant qu'elle est inconnue) ou `null` ; `positionMs` a été lue à `at` (ms Unix) ; `repeat` vaut `off`, `all` ou `one`. Sans service en marche ni contrôleur, résout un état inactif sans lier le service. |
| `playAlbum({ album, startFile, positionMs, tags, strings })` | Envoie la demande en une chaîne JSON au service, qui liste de nouveau le dossier de l'album (racine + `relPath`), le met en file dans l'ordre des fichiers et joue depuis `startFile` à `positionMs` (le premier fichier à 0 quand `startFile` est `null` ou absent). `tags` associe un nom de fichier à `{ title, artist }` ; `strings` porte les textes montrés hors de la vue web (`channel` et `stop` de la notification, l'avis de reprise, les libellés de la fenêtre vidéo). Résout une fois la file posée ; rejette avec le code du service : `invalid_arguments`, `not_found`, `denied`, `uri_not_allowed`, `empty`, `superseded` (un Arrêter, une pause ou un autre album est venu pendant le chargement), `failed`. |
| `play()`, `pause()` | Joue ou met en pause la file. |
| `next()`, `previous()` | Le fichier suivant (le premier de nouveau avec la répétition `all`) ; le début du fichier après ses premières secondes, sinon le fichier précédent. |
| `seekTo({ positionMs })` | Se déplace dans le fichier en cours. Rejette `invalid_arguments` pour une position absente ou négative. |
| `setShuffle({ on })` | Mélange l'ordre de lecture seulement ; la file garde l'ordre de l'album. Rejette `invalid_arguments` sans `on`. |
| `setRepeat({ mode })` | `off`, `all` (l'album) ou `one` (le fichier). Rejette `invalid_arguments` pour un autre nom. |
| `stop()` | Envoie le STOP du service : le son et la notification s'arrêtent, la file reste dans le service, inactive. Résout tout de suite quand aucun service ne tourne. |
| `volume()` | Résout `{ level, max }` du flux musique d'Android. Sans besoin du service. |
| `adjustVolume({ direction })` | Un pas `up` ou `down` sur le flux musique, le panneau de volume d'Android affiché, et résout le nouveau `{ level, max }`. Rejette `invalid_arguments` pour une autre direction. |
| `positions()` | Résout `{ positions: [{ albumId, rootId, fileName, positionMs, updatedAt }] }`, les positions que le service a gardées, par identifiant d'album ; `fileName` `null` pour un album joué jusqu'au bout. Lit le stockage du lecteur et ne lie jamais le service. |
| `lastSession()` | Résout `{ session }` : `{ album, fileName, positionMs, shuffle, repeat, title, single }` de la dernière file (`title` le tag du fichier, sinon son nom sans extension ; `single` vrai quand ce fichier seul était en file, une chanson qu'un tag média a jouée seule), ou `null`. Lit le stockage du lecteur, ne lie rien et ne démarre rien. |
| `resumeLast({ strings })` | Joue la dernière file depuis son fichier et sa position, avec son mélange et sa répétition, par le `RESUME_LAST` du service ; l'album est listé de nouveau comme pour `playAlbum`. Rejette `no_session` tout de suite sans dernière file, sinon avec les codes de `playAlbum`. |
| `forgetRoot({ rootId })` | Pour une racine retirée : le `FORGET_ROOT` du service arrête son album s'il est en file ; ses positions et la dernière file quand elle est de cette racine sont oubliées, directement dans le stockage du lecteur quand aucun service ne tourne. Rejette `invalid_arguments` sans `rootId`. |
| `dismiss()` | Range la dernière file : le `DISMISS` du service garde où elle en était, arrête et vide la file ; la dernière file est oubliée (directement dans le stockage quand aucun service ne tourne) ; les positions restent. |
| Événement `state` | L'objet de `state()` après chaque changement du lecteur ou de l'album. `{ active: false, … }` quand le service disparaît. |
| Événement `trackSkipped` | `{ fileName, code }` : un fichier que le service n'a pas pu lire et a sauté (`denied`, `not_found`, `uri_not_allowed`, `failed`) ; `fileName` `null` et `code` `all_unreadable` quand aucun fichier de l'album ne se lit. |
| `setVideoMode({ mode, rect })` | Place la vidéo en cours : `none` (le son seul), `inline` (sur `rect`, `{ x, y, width, height }` en px CSS depuis le coin de la vue web), `full` ou `floating`. Rejette `invalid_arguments` pour un autre mode, ou `inline` sans `rect` de taille positive. Sans service en marche ni contrôleur, cache la vidéo et ne lie rien. |
| `mirrorLibrary({ roots, albums, strings })` | Copie la bibliothèque pour les tags média lus appli fermée, dont l'index vit dans la base SQLCipher qu'ouvre la vue web : `roots` `[{ id, kind, uri, name }]` et `albums` `[{ id, rootId, relPath, name }]` vont dans les SharedPreferences `erplibre_media_library` (privées ; adresses d'arborescence et noms de dossiers, aucun fichier), `strings` dans les textes du lecteur. Au plus 20 000 albums (l'appli envoie les 20 000 premiers dans l'ordre de la liste des albums). Écrit sur un fil d'arrière-plan, une écriture après l'autre ; ne lie rien et ne joue rien. Rejette `invalid_arguments` pour une liste absente ou plus d'albums. L'appli l'envoie au démarrage et après chaque balayage et chaque retrait d'une racine. |
| `tagAction({ text })` | Exécute l'action du texte d'un tag média, comme le fait un tag touché appli fermée. Volume plus bas ou plus haut fait un pas du flux musique, le panneau de volume d'Android affiché, sans le service, et résout `{ done: "volume", level, max }`. Suivant et précédent sans service en marche rejettent `nothing_playing`. Les autres actions vont à la commande `TAG` du service avec le texte tel quel, lu de nouveau là-bas, et résolvent `{ done: "session" }` : lecture/pause met en pause ce qui joue ou joue ce qui est en pause (un album terminé reprend à son premier fichier) et, sans file, reprend la dernière file comme `resumeLast` ; suivant passe au fichier suivant (rien au dernier) ; précédent revient au début du fichier après ses premières secondes, sinon au fichier précédent ; sans file, ils rejettent `nothing_playing`. Un album est trouvé dans le reflet de la bibliothèque et joue comme le décrit Reprise (rejette `not_found`, `ambiguous`, ou les codes de `playAlbum`). Rejette `invalid_arguments` pour un texte qui n'est pas un tag média, avant toute liaison, sinon avec le code du service (`nothing_playing`, ou ceux de `resumeLast`). |
| `startTagActivity({ text })` | Lance le texte d'un tag d'album par `MediaKeyActivity`, pour une touche d'album du Stream Deck pressée appli cachée : Android 12 et suivants ne laissent le lecteur passer au premier plan que pendant que l'appli a une activité visible. Résout `{ started: true }` une fois l'activité lancée en 1,5 s ; l'activité joue alors l'album comme `MediaTagActivity` et dit elle-même ses échecs. Résout `{ started: false }` sinon (Android bloque un lancement en arrière-plan sans erreur), et un lancement tardif ne lance alors rien. Rejette `invalid_arguments`, sans rien lancer, pour un texte qui n'est pas un tag d'album. Ne lie rien. |
| `tagLock()` | Le mode d'un tag média touché sur un téléphone verrouillé, `{ mode: "play" \| "unlock" }` : la chaîne `tag_lock` des SharedPreferences `erplibre_media_player` du lecteur, `"play"` quand aucune n'a été enregistrée ou que la valeur est inconnue. Ne lie rien. |
| `setTagLock({ mode })` | Enregistre ce mode, que `MediaTagActivity` lit appli fermée. Rejette `invalid_arguments`, sans rien écrire, pour un mode autre que `"play"` ou `"unlock"`. Ne lie rien. |
| Événement `positionSaved` | Une entrée de `positions()`, chaque fois que le service la garde pendant que l'appli y est connectée ; `positions()` lit celles gardées appli fermée. |
| Événement `videoMode` | `{ mode, by }` : un mode que la fenêtre vidéo a pris sur un geste de la personne : `full` par `tap` (un toucher sur la fenêtre flottante, ou l'action plein écran de TalkBack), `none` par `close` (son bouton fermer), le mode d'avant le plein écran par `exit_full` (Retour ou le bouton plein écran des commandes). |

Les méthodes qui passent par le service (toutes sauf `volume`, `adjustVolume`, `positions`, `lastSession`, `mirrorLibrary`, `tagLock`, `setTagLock`, `startTagActivity` et le volume de `tagAction`) rejettent `unavailable` quand il ne répond pas en 5 s.

### Session

- Le greffon ne lie le service que pour une commande, ou à `load()` et au
  retour dans l'appli quand le service tourne déjà (démarré par la touche
  Lecture d'un casque ou par la carte média d'Android pendant que la vue
  web restait vivante) ; lier un service en marche ne démarre rien. Rien
  dans le greffon ne joue sans `playAlbum` ou `play`.
- `playAlbum` et `stop` passent par les commandes personnalisées de la
  session `PLAY_ALBUM` et `STOP`, dont l'argument est une chaîne JSON sous
  la clé `json` ; un échec porte son code sous `code`. Le service n'offre
  `PLAY_ALBUM` qu'à l'uid de l'appli, et `STOP` à tout contrôleur auquel
  Media3 fait confiance (la notification, l'écran verrouillé) ; il refuse
  les autres. Aucun contrôleur ne fixe la file lui-même. `tagAction`
  envoie `TAG` (`{ "text": … }`), offerte à l'uid de l'appli seulement,
  comme `PLAY_ALBUM`, de même que `TAG_CANCEL`, sans argument, qui
  supplante un `TAG` dont la réponse est encore attendue pour que son
  album ne démarre jamais plus tard ; elle ne met jamais en pause ni
  n'arrête ce qui joue.
- Le contrôleur est construit pour le fil principal
  (`setApplicationLooper`) et chaque appel sur lui s'y exécute. Une
  commande attend la connexion sans bloquer ce fil (un rappel sur le futur
  de la connexion), avec un délai de 5 s après lequel une connexion encore
  en attente est abandonnée. Une déconnexion libère le contrôleur et envoie
  `state` inactif ; la commande suivante ou le retour dans l'appli se
  reconnecte. `handleOnDestroy` le libère.

### Reprise

- Le service garde, dans ses propres SharedPreferences
  `erplibre_media_player` (privées, lisibles sans la vue web), la clé
  `strings` (les textes reflétés), `last` (la dernière file : album,
  fichier, position, mélange, répétition, tags) et une clé
  `pos.<albumId>` par album (`{ rootId, file, positionMs, updatedAt }`).
  Rien d'autre : ni jeton, ni serveur, ni note. `updatedAt` est l'heure
  ISO qu'écrit `Date.toISOString()`, si bien que l'appli compare deux
  sauvegardes comme des chaînes.
- Où un album reprend (`ResumePolicy`) : dans les 3 premières secondes
  d'un fichier, à son début ; dans ses 5 dernières, au début du fichier
  que le lecteur joue ensuite (dans l'ordre aléatoire quand le mélange est
  actif) ; quand aucun fichier ne suit, nulle part : l'album laisse une
  pierre tombale (`file` `null`, datée) et recommence, et la dernière file
  pointe sur son premier fichier. Un album qui finit sur son dernier
  fichier illisible finit de même.
- Gardée à une pause, à un changement de fichier, toutes les 10 s pendant
  la lecture, à Arrêter, à `dismiss`, à un nouvel album et à la fin du
  service ; chaque sauvegarde part en `positionSaved` vers l'appli
  seulement.
- Appli fermée, la touche Lecture d'un casque (`PlayerButtonReceiver`, le
  récepteur des boutons média de Media3) ou la carte média d'Android (le
  service déclare aussi `android.media.browse.MediaBrowserService`) fait
  demander par Media3 la dernière file au service
  (`onPlaybackResumption`) : elle est listée de nouveau par le garde
  d'URI de la bibliothèque, comme pour `playAlbum`, si bien qu'une file
  gardée n'ouvre jamais un fichier que le garde refuse. Ce sont les seuls
  démarrages sans l'appli, et chacun est un geste. La carte reprend tant
  qu'Android l'affiche après la fin de la lecture ; après un redémarrage,
  Android n'affiche aucune carte, car il n'en demande qu'à un
  `MediaLibraryService`, ce que ce service n'est pas.
- La touche Lecture d'un casque ne démarre rien sans dernière file, ni
  quand sa racine n'est plus autorisée (l'avis ci-dessous le dit alors).
  Une reprise qui échoue une fois démarrée (dossier déplacé ou vidé) le
  dit par le même avis ; quand un casque a démarré le service, l'avis est
  un instant sa notification de premier plan, puis le service s'arrête.
- Un tag d'album joue son album dans l'ordre, une fois (sans mélange ni
  répétition), et remplace tout de suite ce qui joue ; l'album interrompu
  garde sa place. « Continuer » ne commence jamais avant la piste du tag :
  la place gardée de l'album (ou la place de la file quand c'est l'album
  en file) quand elle est à cette piste ou après, sinon cette piste depuis
  son début ; une place dont le fichier a quitté le dossier commence elle
  aussi à cette piste. L'album en file que le tag nomme continue tel quel,
  si bien qu'un second toucher reprend. « Juste cette chanson » met ce
  fichier seul en file, le premier de l'album quand le tag n'en nomme
  aucun (le service liste l'album pour savoir lequel, si bien que ce tag
  reprend lui aussi) : elle ne garde que la dernière file (marquée
  `single`, pour qu'une reprise rejoue cette chanson seule, et que le même
  tag la reprenne après la fermeture de l'appli), jamais la position de
  l'album, que « Lire » sur la page de l'album reprend toujours.
- Quand Android 12 ou plus récent refuse le démarrage au premier plan
  d'une reprise (l'appli longtemps en arrière-plan), un avis sous l'id
  9402, sur le canal du lecteur et dans la langue de l'appli, le dit ; un
  toucher ouvre l'appli.

### Vidéo

- Un fichier vidéo s'affiche dans un `PlayerView` de Media3 au-dessus de
  la vue web, qui lit en place des fichiers `content://` de toute taille.
  Son hôte est gardé à la position et à la taille de la vue web, si bien
  qu'il ne couvre jamais les barres du système ni l'encoche.
- Modes : `inline` sur la boîte 16:9 de l'écran du lecteur, que la page
  envoie au montage, après chaque rendu et à un défilement ou un
  redimensionnement, si bien que la vidéo suit la boîte ; `full` sur toute
  la vue web, avec les commandes du lecteur, quitté par Retour ou le
  bouton plein écran ; `floating`, une fenêtre large de 45 % du petit côté
  (25 % une fois réduite par son bouton, jamais moins que la largeur de
  ses deux boutons), aux proportions de la vidéo, ses boutons fermer et
  réduire dans une barre au-dessus de la vidéo pour que toute l'image
  reste au doigt, qui apparaît en haut à droite (le bas porte le
  mini-lecteur), que le doigt déplace et qui se colle au bord le plus
  proche quand il la lâche ; `none`, le son seul.
- L'appli demande `floating` quand une vidéo joue hors de l'écran du
  lecteur, et jamais `full` d'elle-même : seuls « Plein écran » ou un
  toucher sur la fenêtre flottante l'ouvrent. Le bouton fermer de la
  fenêtre ne laisse que le son pour cet élément ; la vidéo suivante ouvre
  de nouveau la fenêtre.
- La piste vidéo est désactivée tant que le mode est `none`, et tant que
  l'appli est arrêtée hors de l'image dans l'image, si bien qu'une vidéo
  fermée ou cachée se joue en son seul. TalkBack lit la fenêtre comme
  « Fenêtre vidéo », avec les actions plein écran, déplacer à gauche,
  déplacer à droite et réduire ou agrandir ; les libellés suivent la
  langue de l'appli, reflétés comme ceux de la notification. Sur l'écran
  du lecteur, TalkBack lit la boîte de la page et son bouton, pas la vue
  native ; le plein écran lui cache la page en dessous.
- Seuls les contrôleurs de l'appli elle-même peuvent poser la surface
  vidéo ou choisir les pistes : le contrôleur d'une autre appli, même de
  confiance, ne peut ni prendre l'image ni rallumer la piste d'une vidéo
  fermée.
- Image dans l'image : tant qu'une vidéo joue dans un autre mode que
  `none`, quitter l'appli la garde dans l'image flottante d'Android, aux
  proportions de la vidéo (bornées aux limites de 2,39:1 d'Android), sans
  contrôles ni boutons. Android 12 et plus y entrent d'eux-mêmes d'après
  les paramètres de l'activité, mis à jour à chaque changement du lecteur
  ou du mode ; Android 8 à 11 y entrent depuis Accueil ; sous Android 8,
  il n'y en a pas. L'image n'est pas offerte pour un son, une vidéo en
  pause ou une fenêtre fermée. Fermer l'image (l'image dans l'image prend
  fin et l'appli s'arrête, dans un ordre ou l'autre) laisse le son, comme
  le bouton fermer de la fenêtre : l'appli reçoit
  `videoMode {mode: "none", by: "close"}` et garde cet élément en son à
  son retour. Agrandir l'image revient au mode d'avant.

### MediaTagActivity

- Une carte dont le premier enregistrement est du type externe
  `erplibre.ca:media` ouvre `MediaTagActivity`, jamais l'écran principal
  de l'appli : ni déverrouillage, ni vue web, ni « carte reçue ».
  L'activité est translucide, d'alpha 0 et insensible au toucher, dans une
  tâche à elle et hors des Récents ; elle exécute l'action du tag et se
  ferme. La plupart des téléphones ne lisent les tags NFC qu'écran
  déverrouillé : « appli fermée » y veut dire « téléphone déverrouillé » ;
  là où le téléphone les lit verrouillé, l'activité s'affiche par-dessus
  l'écran de verrouillage, et le mode choisi dans Options › Bibliothèque
  média (`setTagLock`) décide, pour toutes les actions du tag. « Jouer
  sans déverrouiller », par défaut, l'exécute et laisse le téléphone
  verrouillé. « Demander le déverrouillage » appelle
  `requestDismissKeyguard` (Android 8 et suivants) : un verrou par simple
  balayage part tout de suite, un code, un schéma ou un mot de passe
  affiche son invite, et le tag ne s'exécute qu'une fois le téléphone
  déverrouillé ; une invite annulée ne lance rien et ne dit rien, une
  erreur dit « Déverrouillez le téléphone, puis touchez le tag à
  nouveau. » en message, comme Android 7, qui ne peut pas demander.
  Le délai de 8 s part quand le tag s'exécute, jamais pendant l'invite.
- Elle lit l'intention par la garde de lancement de `NfcPlugin` (une
  intention fraîche portant le Tag de la carte, ni relancée depuis les
  Récents ni déjà traitée), puis seulement le premier enregistrement,
  décodé en UTF-8 strict et lu comme le texte de `tagAction`. Volume plus
  bas ou plus haut fait un pas du flux musique avec le panneau d'Android,
  sans le service ; suivant et précédent quand rien ne tourne disent
  « Rien ne joue. » ; lecture/pause et un album vont à la commande `TAG`
  du service, comme l'envoie `tagAction`.
- Android 12 et suivants ne permettent le démarrage au premier plan du
  lecteur que pendant que l'appli a une activité visible : après un
  succès, l'activité reste donc 1,5 s de plus. Sans réponse en 8 s, elle
  envoie `TAG_CANCEL`, pour que l'album ne démarre jamais plus tard, et
  dit que le tag n'a pas pu lancer la lecture.
- Un album introuvable, deux albums de ce nom, un accès au dossier retiré
  ou un tag illisible sont dits par une notification sur le canal du
  lecteur (id 9403, dans la langue de l'appli) qui ouvre l'appli au
  toucher ; « Rien ne joue. » est un court message, comme toute notice
  quand l'appli ne peut pas publier de notifications. Android cache un
  Toast derrière l'écran de verrouillage : téléphone verrouillé,
  l'activité affiche donc elle-même le message, par-dessus l'écran de
  verrouillage, 3,5 s ou jusqu'à un toucher. Aucune permission n'est
  ajoutée : `NFC` et `FOREGROUND_SERVICE_MEDIA_PLAYBACK` sont déjà là.

### MediaKeyActivity

- Une touche d'album du Stream Deck pressée appli cachée (téléphone
  verrouillé, ou une autre appli devant) et lecteur à l'arrêt passe par
  `startTagActivity` vers `MediaKeyActivity`, une sous-classe de
  `MediaTagActivity` qui prend son tag de l'appli plutôt que d'une carte :
  la même fenêtre transparente par-dessus l'écran de verrouillage, le même
  mode d'Options › Bibliothèque média pour un téléphone verrouillé, la
  même route, le même délai et les mêmes avis. Elle n'est pas exportée et
  n'a pas de filtre d'intention : aucune autre appli ne peut lui remettre
  un tag. Elle ne lit que ses deux extras, le texte du tag par
  `MediaTag.parse`, et ne lance qu'un album. Un jeton, vérifié d'abord, la
  lie à l'appel du plugin : une activité qu'Android lance après l'attente
  de 1,5 s se ferme aussitôt, puisque l'appli a alors envoyé l'album par
  `tagAction`. Avec l'option du Stream Deck « Un appui sur le deck allume
  l'écran du téléphone » cochée, elle allume aussi l'écran, sauf pendant
  que le deck reste allumé pour la musique (Options › Mise en veille), où
  le téléphone reste en veille et l'album démarre derrière l'écran
  verrouillé (`DeckPowerOptions.albumKeyTurnsScreenOn`). Un lecteur qui
  joue, ou une page visible, garde `tagAction`.

## MediaImportPlugin

**Fichiers :**
- Pont TS : `src/plugins/mediaImportPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/media/MediaImportPlugin.java`
- Écriture dans le dossier d'un album : `AlbumWriter.java`, dans le même dossier
- Entrée du partage : `MediaShareActivity.java`, dans le même dossier
- Règles pures et testables : `ShareStreams.java` (quels flux partagés
  passent), `ImportCopy.java` (la copie des octets et ses
  bornes), `MediaSniff.java` (le type lu dans les premiers octets),
  `ImportNames.java` (noms), `ImportLimits.java` (limites), `FreeSpace.java`
  (où l'espace libre se lit)

**Nom d'enregistrement :** `MediaImport`.

Copie des fichiers audio et vidéo choisis sur le téléphone, ou partagés par
une autre appli, dans le dossier d'un album d'une racine de la bibliothèque
que l'appli peut écrire, en natif et en flux : un fichier n'est jamais tenu
entier en mémoire.

### API

| Méthode | Description |
|---------|-------------|
| `pickFiles()` | Ouvre `ACTION_OPEN_DOCUMENT` pour des `audio/*` et `video/*` ouvrables, plusieurs fichiers à la fois, et rend `{ source: { sourceId, files: [{ index, name, size, mime }] } }`, ou `{ source: null }` quand le sélecteur est fermé. `sourceId` vaut `pick-` et 16 chiffres hexadécimaux ; `name` est nettoyé par `ImportNames.clean` (`media` quand il n'en reste rien), `size` vaut `null` quand le fournisseur ne le dit pas. Rejette `no_picker` sans sélecteur. |
| `freeSpace({ rootUri })` | Rend `{ bytes }`, l'espace libre du volume de la racine, `null` s'il est inconnu. Rejette `uri_not_allowed` pour une racine non tenue en écriture. |
| `importFiles({ importId, sourceId, indexes?, target })` | Copie les fichiers de la source (tous, ou ceux de `indexes`) dans l'ordre des index vers `target`, `{ rootUri, relPath }` (un album, `""` pour la racine elle-même) ou `{ rootUri, newAlbum }` (un dossier au sommet de la racine), et rend `{ importId, relPath, createdFolder, saved: [{ index, name, savedAs, size }], skipped: [{ index, name, reason }], cancelled }`. Rejette `invalid_arguments`, `unknown_source`, `uri_not_allowed`, `folder_invalid`, `busy` (un autre import tourne), `denied` (autorisation retirée), `gone` (album ou racine disparu), `failed` ; la source est alors gardée. |
| `cancelImport({ importId })` | L'import s'arrête au tampon suivant : le fichier en cours est laissé de côté `cancelled`, les suivants ne sont pas tentés, et la réponse porte `cancelled: true`. Un `importId` inconnu n'est pas une erreur. |
| `forgetSource({ sourceId })` | Oublie la source et ses URI. Une source inconnue n'est pas une erreur. |
| `takePendingShare()` | Rend `{ share: { sourceId, files, dropped } }` pour le partage pas encore pris (`sourceId` vaut `share-` et 16 chiffres hexadécimaux, `files` comme pour `pickFiles`, `dropped` les fichiers laissés de côté au-delà de 500), une seule fois ; `{ share: null }` quand il n'y en a pas ou que sa source n'est plus là. |
| Événement `importProgress` | `{ importId, index, count, name, bytes, size, doneBytes, batchBytes }` : l'index du fichier dans la source, les fichiers de l'import, les octets écrits et la taille annoncée du fichier, les octets écrits et le total annoncé de l'import (`null` quand une taille est inconnue) ; au plus toutes les 250 ms et une fois à la fin de chaque fichier. |
| Événement `mediaShare` | `{ sourceId, count, dropped }` : un partage est prêt, retenu jusqu'à ce qu'un écouteur existe (l'appli l'ajoute une fois déverrouillée) ; l'appli ouvre alors `/media/import/share`, ou recharge cet écran quand il est affiché. |

Raisons d'un fichier laissé de côté : `not_media` (les premiers octets ne
sont d'aucun format audio ou vidéo que la bibliothèque lit),
`type_mismatch` (l'extension contredit les octets), `name_taken` (tous les
suffixes jusqu'à « (999) » pris), `too_large` (plus de 4 Gio − 1),
`batch_full` (16 Gio ou 500 fichiers atteints), `no_space` (512 Mio ne
resteraient plus libres, ou le stockage se dit plein), `unreadable`,
`gone`, `write_failed`, `cancelled`.

### Ce que JavaScript peut nommer

Le greffon lit et écrit sous l'identité de l'appli, donc JavaScript ne
passe jamais l'URI d'un fichier :

- une source est un `sourceId` que le greffon a fait ; les URI choisies
  restent natives, lues sous l'autorisation temporaire du sélecteur et
  jamais rendues persistantes. Au plus 4 sources sont gardées, la plus
  ancienne s'en va ; une source est oubliée quand son import rend sa
  réponse ;
- le `rootUri` d'une cible doit être l'arbre d'une autorisation persistante
  qui tient lecture et écriture (`MediaUris` sur ces seules autorisations) :
  une racine en lecture seule et la source « Tous les médias du
  téléphone » sont refusées `uri_not_allowed`. `relPath` se résout comme le
  balayage l'a nommé (`FolderPath`) ; un nom `newAlbum` passe
  `ImportNames.folderName` (vide, plus de 240 octets UTF-8, un point au
  début, ou l'un de `" * / : < > ? \ |` est refusé `folder_invalid`, jamais
  changé). Un sous-dossier de ce nom exact est repris, sinon un du même nom
  comparé sans casse, sinon le dossier est créé.

### Écriture d'un fichier

- La tête (512 octets) est lue et vérifiée avant toute création : type par
  `MediaSniff`, nom par `ImportNames.typed` (un nom sans extension média
  reçoit celle qui a été reconnue), puis un nom libre par
  `ImportNames.unique` parmi les noms du dossier, comparés sans casse : un
  nom pris reçoit « (2) », « (3) »…, jamais écrasé.
- Chaque fichier s'écrit dans un fichier partiel caché, `.erplibre-part-` et
  16 chiffres hexadécimaux, créé en `application/octet-stream`, puis renommé
  une fois vidé et synchronisé. Un fournisseur qui ne sait pas renommer
  reçoit directement le nom final. Tout échec ou annulation supprime ce qui
  a été créé : un fichier partiel n'est jamais visible. Les fichiers
  partiels de plus de 24 h d'un dossier où l'on écrit restent d'une copie
  que le processus n'a pas survécue, et sont supprimés.
- Les bornes de chaque fichier se vérifient sur sa taille annoncée avant
  de l'ouvrir, puis sur les octets écrits, avant chaque tampon de 64 Kio :
  4 Gio − 1 par fichier, 16 Gio et 500 fichiers par import, et 512 Mio
  laissés libres, lus sur le descripteur du fichier partiel en écriture
  (`fstatvfs`) quand c'est un fichier ordinaire. L'espace libre affiché
  vient de `StatFs` sur le volume d'un arbre d'`ExternalStorageProvider`,
  sinon de la table des racines du fournisseur, qu'`ExternalStorageProvider`
  refuse à l'appli.
- Un nouveau dossier d'album dans lequel l'import n'a rien enregistré est
  supprimé à la fin.
- Les copies passent une à la fois sur un fil à elles, les noms et l'espace
  libre sur un autre. `handleOnDestroy` annule l'import et arrête les deux
  fils.

### MediaShareActivity

- « ERPLibre — bibliothèque média » dans le menu Partager d'Android : les
  `SEND` et `SEND_MULTIPLE` d'`audio/*` et de `video/*` arrivent à cette
  activité translucide, dans une tâche à elle et hors des Récents, jamais
  à `MainActivity` ni au partage de notes (`CustomSendIntentActivity` garde
  `text/plain`, `image/*` et `video/*`, un fichier à la fois). Aucune
  permission n'est ajoutée.
- Elle lit `EXTRA_STREAM` (sinon le ClipData) dans un seul bloc de
  rattrapage : les extras viennent de l'appli qui partage. Chaque flux est
  relu depuis sa chaîne (`Uri.parse(raw.toString())`), car un `Uri`
  désérialisé peut nommer dans ses parties un autre fournisseur que dans sa
  chaîne ; c'est cet URI qui est vérifié, transmis et ouvert. Un flux est
  gardé quand le ClipData le porte (l'autorisation de lecture de l'appli
  qui partage ne couvre que le ClipData) et que `ShareStreams.accepted`
  l'accepte : un URI `content` sous `FLAG_GRANT_READ_URI_PERMISSION`, qui
  ne vient ni des fournisseurs de l'appli elle-même ni de ceux des
  contacts, du journal d'appels, des messages, de l'agenda ou des
  réglages. Au plus 500 sont gardés, les autres comptés. Rien de gardé :
  « Aucun fichier audio ou vidéo lisible dans ce partage. », puis elle se
  termine.
- Elle transmet les URI gardés à `MainActivity` dans une intention
  explicite de l'action propre à l'appli
  `ca.erplibre.home.action.MEDIA_SHARE`, en ClipData avec l'autorisation
  de lecture, qui appartient alors à `MainActivity` et survit à cette
  activité, plus un secret du processus en cours (`ShareNonce`). Le
  greffon ignore cette action sans le secret, si bien qu'une autre appli
  qui lance `MainActivity` avec elle n'ouvre rien, saute une intention
  relancée depuis les Récents ou déjà prise, et vérifie chaque URI de
  nouveau. Les fichiers passent ensuite par l'écran d'import et
  `importFiles` comme les fichiers choisis, leurs octets vérifiés par
  `MediaSniff`.

## MediaDropPlugin

**Fichiers :**
- Pont TS : `src/plugins/mediaDropPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/media/MediaDropPlugin.java`
- Serveur, absent d'une construction `-PnoMediaDrop` :
  `android/app/src/mediadrop/java/ca/erplibre/home/media/` (`DropServers`,
  `DropServer`, `DropHttp`, `DropAuth`, `DropPage`, `SelfSignedCert`,
  `Der`, `DropTls`) ; cette construction compile le remplaçant
  `src/nomediadrop/java/ca/erplibre/home/media/DropServers.java`, qui
  n'ouvre rien
- Album photo : `PhotoSink`, `PhotoWriter`, `PhotoKinds` (purs) et
  `MediaStorePhotos` dans `android/app/src/main/java/ca/erplibre/home/media/`
- Écran : `src/components/media/drop/media_drop_component.ts`, ses textes
  dans `src/services/media/mediaDrop.ts`

**Nom d'enregistrement :** `MediaDrop`.

Ouvre, à la main et pour un album, une page HTTPS temporaire sur l'adresse
Wi-Fi du téléphone, par laquelle le navigateur d'un ordinateur envoie des
fichiers audio et vidéo vers un album de musique ou de vidéo, ou des
photos vers l'album photo du téléphone « Pictures/ERPLibre ». Chaque envoi
passe par les vérifications d'un import depuis le téléphone
(`AlbumWriter`, ou `PhotoWriter` pour les photos) ; rien d'autre n'est
gardé.

L'album photo prend JPEG, PNG, WebP, HEIC/HEIF et GIF, reconnus par leurs
premiers octets (`MediaSniff.image`), jamais par le nom ; un album de
musique refuse une photo et l'album photo refuse l'audio et la vidéo.
Dès Android 10, une photo est une ligne MediaStore de l'appli
(`RELATIVE_PATH` `Pictures/ERPLibre/`), écrite en attente et publiée une
fois synchronisée : aucune autorisation. Sur Android 7 à 9, c'est un
fichier du dossier public Pictures, qui demande `WRITE_EXTERNAL_STORAGE`,
demandée par `start` avant l'ouverture de la page.

### API

| Méthode | Description |
|---------|-------------|
| `available()` | Rend `{ available }` : `false` dans une construction `-PnoMediaDrop`, dont l'écran dit alors « Retiré de cette version ». |
| `start({ target, lang })` | Ouvre la page pour `target` : `{ photos: true }` pour l'album photo, sinon un album de musique ou de vidéo vérifié comme pour `importFiles` (`{ rootUri, relPath }` ou `{ rootUri, newAlbum }`) ; ses textes en `lang` (`fr` ou `en`). Rend `{ url, code, fingerprint, ssid, album, relPath, kind, closesAt, maxFileBytes, maxBatchBytes, freeBytes, vpn }` : `url` vaut `https://<IPv4 Wi-Fi>:<port>/`, `code` les 6 chiffres, `fingerprint` le SHA-256 du certificat servi en hexadécimal séparé par des deux-points, `ssid` `null` quand Android le cache, `relPath` le dossier de l'album (celui d'un nouvel album tel que créé ou réutilisé, `Pictures/ERPLibre` pour les photos), `kind` `media` ou `photos`, `closesAt` l'heure en ms de la fermeture sans envoi, `freeBytes` `null` s'il est inconnu, `vpn` `true` quand un VPN tourne. Rejette `removed`, `not_wifi`, `uri_not_allowed`, `folder_invalid`, `denied`, `gone`, `busy` (une page est ouverte), `storage_denied` (photos, Android 9 ou plus ancien), `invalid_arguments`, `failed`. |
| `stop()` | Ferme la page (`closed_by_phone`) ; aucune page ouverte n'est pas une erreur. |
| Événement `dropState` | `{ state, name?, savedAs?, bytes?, size?, reason?, received, closesAt }`, `received` comptant les fichiers enregistrés : `waiting`, `connected` (le code a été tapé), `receiving` (au plus toutes les 250 ms), `saved`, `refused` (`reason` : une raison de `importFiles`, `not_image`, `name_invalid` ou `cut`), puis `stopped` une fois, en dernier, avec sa raison. |

Raisons de fermeture : `closed_by_phone` (« Arrêter » ou l'écran quitté),
`closed_by_page` (« Terminer » sur l'ordinateur), `left_app` (l'appli est
passée en arrière-plan : Accueil, une autre appli, le bouton
d'alimentation), `idle` (10 minutes sans connexion ni octet envoyé),
`too_many_codes`, `wifi_lost` (le réseau est perdu ou perd l'adresse),
`failed`.

### Routes HTTP

| Route | Réponses |
|-------|----------|
| `GET /`, `/drop.js`, `/drop.css` | La page, son script et son style : aucun script ni style en ligne, aucune ressource externe. |
| `POST /api/login` `{ "code" }` | `200 { token, album, kind, extensions, maxFileBytes, maxBatchBytes, freeBytes }`, `kind` et `extensions` réglant ce que la page offre et vérifie ; `401 wrong_code` avec `left`, après 1 s ; `429 locked` au cinquième code erroné, qui ferme la page ; `409 busy` une fois le code dépensé ; `415 unsupported_media_type` sans type de contenu JSON, avant qu'aucune tentative ne soit comptée. |
| `GET /api/state` | `200 { album, freeBytes, receivedBytes, files, closesInMs }`. |
| `PUT /api/files/<nom>` | `201 { name, size }`, le nom enregistré. Avant le corps : `411 length_required` (sans `Content-Length`, ou avec `Transfer-Encoding`), `400 name_invalid`, `415 not_media` ou `not_image` (extension), `413 too_large`, `batch_full` ou `no_space`, `409 busy` (un envoi à la fois). Pendant l'écriture : `415 not_media`, `not_image` ou `type_mismatch` (premiers octets) ; un corps coupé efface son fichier partiel et ne reçoit pas de réponse. |
| `POST /api/close` | `200 {}`, puis la page se ferme. |

Tout autre chemin répond `404 not_found`, une autre méthode `405
method_not_allowed`, une requête malformée `400 bad_request`, une requête
sans le jeton de session `401 unauthorized`.

Limites : 4 Gio − 1 par fichier, 16 Gio et 500 fichiers par ouverture,
512 Mio toujours laissés libres.

### Choix de sécurité

- Ouverte seulement par un toucher, sur un réseau Wi-Fi qui a une adresse
  IPv4, et liée à cette seule adresse, jamais `0.0.0.0` : port 8743, sinon
  un port choisi par le système. Un VPN ouvre la page tout de même, avec
  un avertissement : le VPN, surtout s'il bloque les connexions hors VPN,
  peut empêcher l'ordinateur de joindre l'adresse.
- Un certificat par ouverture, EC P-256, pour l'adresse Wi-Fi, sa clé en
  mémoire seulement ; TLS 1.2 et 1.3. Le navigateur avertit d'un
  certificat inconnu : la personne compare son empreinte avec celle du
  téléphone avant de continuer.
- Le code est dépensé par la première connexion, qui ouvre la seule
  session ; dès lors seule l'adresse de cet ordinateur est servie, toute
  autre connexion fermée aussitôt. Cinq codes erronés ferment la page. Le
  code QR porte l'adresse seulement, jamais le code.
- L'en-tête `Host` doit nommer l'adresse et le port (`421 misdirected`
  sinon, contre un DNS rebinding) ; sous `/api/`, un `Origin` ou un
  `Sec-Fetch-Site` qui nomme un autre site est refusé (`403
  forbidden_origin`) avant le corps.
- 10 s pour la poignée de main TLS, l'en-tête de la requête et le corps de
  la connexion ; au plus 16 connexions, 4 par adresse, 8 gestionnaires.
- Chaque réponse porte une `Content-Security-Policy` stricte, `nosniff`,
  `no-referrer`, `no-store` et `Cross-Origin-Resource-Policy:
  same-origin`, et jamais d'en-tête `Access-Control-*`.
- La page se ferme après 10 minutes sans connexion ni octet envoyé, quand
  on quitte son écran ou l'appli, à la perte du Wi-Fi et quand le greffon
  est détruit. L'écran du téléphone reste allumé tant qu'elle est ouverte ;
  une mise en veille réglée par la personne est laissée telle quelle.

## ReceivedPhotosPlugin

**Fichiers :**
- Pont TS : `src/plugins/receivedPhotosPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/media/ReceivedPhotosPlugin.java`,
  sa requête dans `ReceivedPhotosQuery.java` (pure)
- Écran : `src/components/applications/gallery/applications_gallery_component.ts`,
  « Ajouter à une note » dans `src/services/gallery/receivedPhotos.ts`

**Nom d'enregistrement :** `ReceivedPhotos`.

Liste les photos de l'album photo du téléphone « Pictures/ERPLibre » (la
cible photo de la page de dépôt), pour les « Photos reçues » de la
galerie. Dès Android 10, elle choisit les lignes que l'appli a écrites
elle-même, par `RELATIVE_PATH` et `OWNER_PACKAGE_NAME` : MediaStore montre
à une appli ses propres lignes sans aucune autorisation, et
`READ_MEDIA_IMAGES` n'est ni déclarée ni demandée. Sous Android 10,
MediaStore ne retient aucun propriétaire : elle lit le dossier par son
chemin, ce que permet l'autorisation de stockage avec laquelle les photos
ont été écrites, et liste toute image qui s'y trouve, quel qu'en soit
l'auteur ; sans cette autorisation la liste est vide. Une appli
réinstallée ne possède plus les lignes écrites avant, qui ne sont alors
plus listées.

| Méthode | Description |
|---------|-------------|
| `list()` | Rend `{ photos: [{ id, uri, name, mimeType, size, addedAt, modifiedAt, width, height }] }`, les plus récentes d'abord, 2000 au plus : `uri` l'URI `content://` de la ligne, dates en ms, `size`, `width` et `height` `null` s'ils sont inconnus. Un fournisseur qui refuse la requête rend une liste vide. |

## MediaSyncPlugin

**Fichiers :**
- Pont TS : `src/plugins/mediaSyncPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/media/MediaSyncPlugin.java`,
  ses vérifications d'arguments dans `MediaSyncArgs.java`, la file et la
  clé dans `TransferQueue.java`, `TransferJob.java`, `TransferKeys.java`
- Moteurs et service, absents d'une construction `-PnoMediaOdoo` :
  `android/app/src/mediaodoo/java/ca/erplibre/home/media/`
  (`MediaTransfers`, `MediaTransferService`, `TransferRunner`,
  `ChunkUploader`, `RangeDownloader`, `MediaRpc`, `SafTransferEnv`) ;
  cette construction compile le bouchon `src/nomediaodoo/java/ca/erplibre/home/media/MediaTransfers.java`

**Nom d'enregistrement :** `MediaSync`.

Envoie des albums de la bibliothèque dans l'Odoo appairé
(`erplibre_mobile_media`) et télécharge des albums d'Odoo dans un dossier
de la bibliothèque, un fichier à la fois, dans le service de premier plan
`dataSync` `MediaTransferService`. La file des tâches par fichier
(`media_transfers.json` dans les fichiers de l'appli) survit à un arrêt
forcé et ne porte aucun secret.

### API

| Méthode | Description |
|--------|-------------|
| `available()` | Résout `{ available }` : `false` dans une construction `-PnoMediaOdoo`. |
| `setStrings({ strings })` | Les textes du service (clés de `TransferStrings`), gardés pour un service qui tourne sans la WebView. |
| `setServer({ server, url, username, db, uid, key, deviceUuid, allowHttp, allowMetered })` | Remet la clé d'appairage d'un serveur, en mémoire seulement, et lève son arrêt `key_needed`. `server` doit être l'identifiant de configuration de synchro `url|username|db`, son URL telle que l'appli l'a gardée et qui se normalise en `url`, `url` normalisée (un schéma, sans barre oblique finale) et `uid > 0`, sinon `invalid_arguments` et rien n'est gardé. |
| `forgetServer({ server })` | Retire cette clé de la mémoire. |
| `enqueueUpload({ batchId, server, albumId, albumName, localAlbumId, files })` | Une tâche par `{ uri, name, size, mtime, sha256, meta }` ; chaque `uri` doit être une URI que la bibliothèque peut lire maintenant (`uri_not_allowed`). `size` `null` est mesurée et `sha256` `null` calculé en natif. Résout `{ jobIds, started }`, `started` `false` quand Android a refusé le service pour l'instant. |
| `enqueueDownload({ batchId, server, albumId, albumName, rootUri, folder, files })` | `rootUri` un arbre tenu en écriture, `folder` `{ relPath }` ou `{ newAlbum }` (vérifié comme pour un import, `folder_invalid`), chaque fichier `{ trackId, name, size, sha256 }` vérifié en natif : un nom de média simple que l'import garde tel quel, non caché, pas `.erplibre-…`, une taille jusqu'à 4 Gio − 1 et un SHA-256 en hexadécimal minuscule (`invalid_arguments`). |
| `jobs({ batchId? })` | Résout `{ jobs }`, chacune `{ id, batchId, direction, server, albumId, albumName, localAlbumId, name, uri, size, mtime, confirmed, state, reason, trackId, savedName, relPath, sha256, upload, processed, extra, updatedAt }`. |
| `pause({ batchId? })`, `resume({ server?, batchId?, automatic? })`, `cancel({ batchId?, jobId? })`, `retry({ batchId })`, `clearFinished({ batchId })` | Commandes ; une annulation met en file le `mobile_abort` d'un envoi ouvert et efface le partiel d'un téléchargement qui n'a pas abouti, de même que `clearFinished` pour une tâche finie. Un partiel reste tant que sa tâche est dans la file, une tâche en échec comprise, si bien qu'un nouvel essai le reprend. Une commande ne démarre le service que si une tâche peut alors tourner, qu'un fichier en vérification est dû d'ici 10 min ou qu'une annulation attend ; revenir dans l'appli avec seulement des tâches arrêtées ne démarre rien. Une reprise automatique remet en file `interrupted`, `time_limit`, `waiting_network`, et `key_needed` d'un serveur dont la clé est en mémoire ; une reprise à la main aussi `paused`, `no_space`, `denied` ; un nouvel essai aussi les échecs qu'un essai peut guérir. |
| `markProcessed({ jobIds })` | Des tâches finies que JavaScript a réconciliées. |
| `hashFiles({ hashId, files })`, `cancelHash({ hashId })` | Le SHA-256 de fichiers de la bibliothèque, lu en natif par tampons de 64 Kio sur un fil à part : `{ hashes: [{ uri, sha256, error }] }`, `error` `gone`, `denied`, `uri_not_allowed`, `cancelled` ou `failed`. |
| `deleteLocal({ uri })` | Efface un document média d'un arbre tenu en écriture, jamais l'arbre, jamais un dossier, après confirmation de la personne. |
| Événements | `transferProgress { jobId, batchId, server, albumId, state, name, confirmed, size, done, total }` (au plus toutes les 250 ms par tâche), `transferState { jobId, batchId, albumId, localAlbumId, direction, state, reason, trackId, savedName, relPath, extra }`, `keyNeeded { server, reason }` (`missing` ou `refused`, gardé jusqu'à ce qu'un écouteur le prenne), `batchDone { batchId, direction, server, albumId, done, skipped, failed }`, `hashed { localAlbumId, name, uri, size, mtime, sha256 }`, `hashProgress { hashId, index, bytes, size }`. |

Refus : `removed` (toute méthode sauf `available` dans une construction
`-PnoMediaOdoo`), `invalid_arguments`, `uri_not_allowed`,
`folder_invalid`, `queue_full` (5000 tâches), `failed`.

États d'une tâche : `queued`, `running`, `interrupted`, `paused`,
`waiting_network`, `key_needed`, `no_space`, `quota_exceeded`,
`server_full`, `denied`, `time_limit`, `verifying`, `done`, `skipped`,
`failed`. `key_needed`, `quota_exceeded`, `server_full` et un `failed`
`no_route`, `database_mismatch` ou `http_refused` arrêtent toutes les
tâches de ce serveur ; les autres continuent. Une clé remise de nouveau ne
lève qu'un arrêt dû à la clé ; les autres arrêts durent jusqu'à un nouvel
essai. Le service publie un avis pour un arrêt qu'une tâche atteint
pendant qu'il tourne, pas pour un arrêt déjà présent à son démarrage.

### Choix de sécurité

- La clé d'appairage vit en mémoire native seulement : jamais dans un
  fichier, une préférence, un journal, un message d'exception ou une
  tâche. Un processus tué la perd, et l'appli la remet à son prochain
  démarrage.
- Chaque appel à Odoo passe par la clé (`Authorization: Bearer` sur les
  routes `erplibre_mobile_media/api/`, `/jsonrpc execute_kw` pour les
  méthodes) : aucun témoin de session, aucune redirection suivie,
  `http://` refusé sauf `allowHttp`.
- Un statut ne vaut un code du contrat que si son corps est du JSON avec
  une chaîne `error` : un 404 ou un 409 qui n'est pas du JSON est
  `no_route` et garde le partiel d'un téléchargement.
- Un téléchargement n'est renommé dans l'album qu'une fois son SHA-256
  vérifié et ses premiers octets de son genre, sous son nom exact : un nom
  pris est un conflit, jamais un suffixe.

<!-- [en] -->

## NfcTransferPlugin

**Files:**
- TS bridge: `src/plugins/nfcTransferPlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/nfctransfer/NfcTransferPlugin.java`
- Reader side of a contact: `IsoDepLink.java`; preparing a file: `SendPrep.java` (pure, testable); the work folder: `TransferCache.java`; the end vibration: `TransferBuzz.java`, same folder
- The protocol it drives, pure and testable: `TransferSender.java`, `ReceiveSession.java` and their neighbours, same folder; the card emulation service: `android/app/src/nfctransfer/java/ca/erplibre/home/nfctransfer/TransferHceService.java`
- Wi-Fi Direct: `WifiPump.java`, `WifiHost.java`, `WifiClient.java`, `WifiAccess.java`, `LinkChoice.java` (pure, testable), same folder; the radio: `android/app/src/nfctransfer/java/ca/erplibre/home/nfctransfer/TransferRadio.java`

**Registration name:** `NfcTransferPlugin`.

Sends one picture or one song from one ERPLibre phone to another held
against it, with no network. The sender's phone answers as a card (HCE)
the APDUs of the ERPLibre AID; the receiver's reads it in reader mode.
No byte of the file crosses the bridge: the screens pass a URI and get
events.

### API

| Method | Description |
|--------|-------------|
| `getStatus()` | `{ removed, nfc, hce, hceRouted, wifiDirect, wifiLocationOff, deviceName }`: `nfc` is `unsupported`, `off` or `on`; `hce` whether the phone can emulate a card; `hceRouted` whether Android routes the AID to this app's service; `wifiDirect` whether it can use Wi-Fi Direct now (Android 10 or later, Wi-Fi on, location services on for Android 10 to 12), the permission aside; `wifiLocationOff` whether only those location services keep it from it; `deviceName` the phone's name (Android's device name, else the model). In a `-PnoNfcTransfer` build it resolves `removed: true` with no capability. |
| `openNfcSettings()` | The system NFC settings, else the wireless settings; rejects `no_settings`. |
| `prepareSend({ uri })` | Copies the file once into `out/` of the work folder, on its own thread, and resolves `{ sendId, name, mime, kind, size, reducible }`. `uri` is a `content://` URI, or a `file://` URI or absolute path under the app's files, cache or their external twins. `mime` and `kind` (`image` or `audio`) are read from the copy's bytes. Rejects `uri_not_allowed`, `read_failed`, `not_media`, `too_large` (above 512 MiB), `no_space` (the copy needs its size plus 8 MiB free). A new file prepared deletes the previous copy unless it is armed. A newer `prepareSend` or `cancelSend` cuts a copy still running, and so does a source that gives no byte for 30 s: that copy rejects `read_failed`, and a provider that never answers holds no later call. |
| `armSend({ sendId, verifyDevice, deviceName, wifiDirect })` | Offers the prepared file to the next phone that touches this one, and asks Android to prefer this app's card service while the app is in front. An empty `deviceName` announces the phone's name. Arming the same file again keeps its session only with the same `verifyDevice`, name and `wifiDirect`; a change cancels that session and arms anew. `wifiDirect` offers Wi-Fi Direct to the receiver, kept only when the phone can use it and the permission is granted. Rejects `no_hce`, `unknown_send`. |
| `confirmCode({ sessionId, same })` | With `verifyDevice`, the answer to the code shown for that session: `true` lets the data flow, `false` cancels it, tells its receiver at its next frame and keeps the copy for another arming. Another session's id changes nothing. |
| `cancelSend()` | Ends the session and stops new ones; the receiver is told at its next frame. The copy is deleted once it has been told, or at once when no session was open; a copy prepared and never armed, or left by a sender already gone, is deleted at once. |
| `restartSend()` | « Start over with this phone »: the live session ends without a word and the next phone's touch opens a new one. |
| `startReceive({ maxBytes, thresholdBytes, deviceName, verifyDevice })` | Reader mode on while the app is in front. On Android 7 to 9 it first asks the storage permission, before any touch. Rejects `nfc_unsupported`, `nfc_off`, `storage_denied`. A session already under way (the screen left and mounted again) is kept; `verifyDevice` applies to its decisions still to come. |
| `stopReceive()` | Reader mode off; a session under way waits for its next touch. |
| `decide({ sessionId, accept, link, codeSame })` | The user's answer to that session's offer. Another session's id changes nothing. `codeSame` confirms that session's code first; with `verifyDevice`, an acceptance without it is ignored. `link` `wifi` without the Wi-Fi Direct permission goes out as `nfc`. |
| `cancelReceive({ sessionId })` | Cancels that session: its files are deleted and the sender is told now or at the next touch. |
| `replaceReceive({ sessionId })` | After `waiting other_sender`: drops that session and its files; the next touch opens a new one. |
| `pickFile()` | Android's document picker for one picture or sound; resolves `{ uri }` with a read grant, or `{ cancelled: true }`. |
| `wifiPermission()` | `{ state }`, `granted` or `denied`, for Wi-Fi Direct: `NEARBY_WIFI_DEVICES` from Android 13, the precise location on Android 10 to 12 (approximate alone is `denied`), always `denied` below Android 10. Nothing is asked. |
| `requestWifiPermission()` | Asks that permission unless granted (the location alias lists precise and approximate together, as Android 12 requires) and resolves `{ state }` as `wifiPermission`. The dialog pauses the app. |
| `getState()` | `{ send, receive }`, each `{ sessionId, state, reason, done, total, peerName, code, wifiReason }` (receive adds `offer` and `accepted`) or `null`; the receive role is `null` unless its session is live, so a refused, replaced or ended session never shows again; `state` is the type of the role's last event, `armed` or `waiting` before the first. |
| Event `transfer` | `{ type, role, … }`: `connected` (`sessionId`, `peerName`, `code`, `resumed`), `offer` (the checked offer: `name`, `mime`, `family`, `size`, `peerName`, `code`, `tooLarge`, `wifiOffered`, `suggestedLink`, `wifiReason`), `waiting` (`reason`), `progress` (`done`, `total`, `link`, at most every 200 ms and at the last segment), `link` (`link`, `fallback`, `reason`: `wifi` once a Wi-Fi Direct link carries the segments, `nfc` with `fallback` true when NFC takes over, `nfc` with a `reason` when a file above the receiver's threshold goes over NFC from the start), `done` (`name`, `mime`, `uri`), `failed` (`reason`), `cancelled` (`byPeer`), `refused` (sender). Not retained: a screen that mounts or resumes calls `getState()`. |

Every method but `getStatus` rejects `removed` in a build made with
`-PnoNfcTransfer`. `failureOf(e)` reads a reject code as a
`TransferFailure` (`no_activity`, `no_settings`, `no_picker` and
`unknown_send` included), else `unknown`.

### Sender

- Arming lasts while the activity is resumed. A pause stops new sessions
  and drops the AID preference; a transfer under way goes on (a phone
  call does not destroy it), and the sender stays armed for the resume.
  Two minutes after the user armed, new sessions stop as well, and so
  they do once a session ends (sent, refused, cancelled, failed).
- From Android 15 (API 35), while a sender is in its slot, the activity
  resumed and the phone not receiving, the phone polls for no tag
  (`setDiscoveryTechnology` with polling off, listening kept): a receiver
  whose reader mode went off (screen locked, app in the background)
  listens as a card, and a polling sender would read it as a tag, under
  Android's unknown-tag dialog. Before Android 15 only reader mode stops
  polling, and it stops card emulation too: polling stays as Android
  sets it.
- A resume is no arming: it lets new sessions in again only when the pause
  stopped them, with the same two-minute deadline and the same count of
  handshakes not accepted. An arming that ran out (`arm_expired`), hit
  its cap (`too_many_attempts`) or whose session ended stays off until
  `armSend`.
- A cancel keeps the sender until its receiver has been answered
  `CANCEL_S` or the session expired, then deletes the copy; a cancel by
  a different code keeps the copy.
- `armSend` over a sender of another file ends that sender with no event:
  the screen sees only the events of the file it armed.

### Receiver and reader mode

- Reader mode reads NFC-A and NFC-B with no NDEF check, with a presence
  check every second; it is on only while receiving and the activity is
  resumed, never for a sender (it would stop card emulation on the same
  phone).
- Each tag connects on the NFC binder thread (`IsoDepLink`, 3 s timeout)
  and runs one contact on a dedicated thread; a tag during a contact is
  ignored. The contact selects the AID, then, when the phone supports
  extended APDUs, probes 2048-byte frames; any failure of the probe
  reconnects and goes on with 256-byte frames. A probe that loses the
  tag ends the contact, and the next contacts of that session send no
  probe and use 256-byte frames.
- A session waiting for its user or for the next touch stays; an ended one
  keeps its last frame until the sender has answered it.

### Wi-Fi Direct

- Android 10 (API 29) and later only: below, joining a group needs the
  owner's user to accept an invitation on screen, and the transfer stays
  on NFC. Android 10 to 12 also need the location services on.
- The receiver suggests it for a file strictly above its own threshold,
  when the sender's hello offers it (the sender armed with `wifiDirect`)
  and this phone can join. Its acceptance carries the link; the receiver
  then asks the credentials over NFC (`WAIT` while the group forms).
- The sender owns a group with a random name (`DIRECT-EL-` and four
  characters) and a random 16-character passphrase, not persistent, and a
  server socket bound to the group owner's address only. The credentials
  travel sealed with the session's key. The first frame of a connection
  must be sealed with the session's key too, within 5 s; any other
  connection is closed with nothing sent, and the sender waits 30 s for
  the right one. A connection from an address of the sending phone
  itself, where its other apps can reach the port, is closed unread at
  once, so idle ones cannot hold the receiver's back until it gives
  Wi-Fi Direct up.
- The same sealed segments as over NFC, CRC32 included, go out at most 64
  ahead of the receiver's last acknowledgment (one every 32 segments);
  a failed check is answered with a negative acknowledgment and the sender
  writes again from that segment. Reads time out after 10 s.
- While Wi-Fi Direct carries the session, an NFC touch only keeps it
  alive, and the phones may part with no « link lost ». A refusal, a group
  that does not form, a join or a socket that fails gives Wi-Fi Direct up
  for the session: a `link` event `nfc` with `fallback`, and the next NFC
  touch asks the first missing segment. The group is removed on both
  sides at the end, on failure, cancel, expiry and fallback.
- A file above the receiver's threshold that Wi-Fi Direct cannot carry
  goes over NFC with no question and no wait, and both screens say why:
  the receiver runs Android 9 or earlier (`receiver_old`), has no Wi-Fi
  Direct (`no_wifi_direct`), has its Wi-Fi off (`wifi_off`) or its
  location services off on Android 10 to 12 (`location_off`), refused the
  permission (`permission`), or the sender offered no Wi-Fi Direct
  (`sender_cannot`). The receiver writes that reason as the second byte of
  its `ACCEPT`, after the link; the sender refuses an `ACCEPT` whose byte
  is outside that closed list, or that names a reason with Wi-Fi Direct.

### What is stored where

- The work folder is `getNoBackupFilesDir()/nfctransfer`: private, outside
  backups, never emptied by Android under storage pressure. `out/` holds
  the sender's copies (`<sendId>.bin`), `in/` the receiver's encrypted
  segments and, during the final check, the decrypted file. Keys and the
  list of received segments live in memory only.
- At start, the plugin deletes every file of `out/` and `in/` whose
  session no longer exists. A scheduler checks every 30 s and ends the
  sessions idle for 10 minutes on either side, with no touch needed.
- A verified file goes to the phone's pictures or music
  (`Pictures/ERPLibre/Reçus/`, `Music/ERPLibre/Reçus/`); both phones
  vibrate for 200 ms at the end.

### Threat model

- The encryption keeps the content from a passive listener and from
  anyone who did not run the exchange.
- With `verifyDevice` off, nothing authenticates the other phone: the few
  centimetres of NFC range, the sender's unlocked screen in front and the
  receiver's confirmation are the only protection, and a party in the
  middle within range goes unnoticed.
- With `verifyDevice` on, on either phone, a party in the middle that
  runs its own exchange with each phone passes once in 10,000 attempts.
  It can compute the sender's code from each answer to a new handshake,
  so the sender, whatever its own setting, answers at most three
  handshakes per arming that are not accepted (and, with its own
  `verifyDevice`, confirmed): more attempts take a new arming by its
  user.
- A relay that forwards the frames unchanged is not detected by the code,
  with or without `verifyDevice`, but it reads nothing: the keys stay
  between the two phones.

<!-- [fr] -->

## NfcTransferPlugin

**Fichiers :**
- Pont TS : `src/plugins/nfcTransferPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/nfctransfer/NfcTransferPlugin.java`
- Côté lecteur d'un contact : `IsoDepLink.java` ; préparation d'un fichier : `SendPrep.java` (pur, testable) ; dossier de travail : `TransferCache.java` ; vibration de fin : `TransferBuzz.java`, même dossier
- Le protocole qu'il pilote, pur et testable : `TransferSender.java`, `ReceiveSession.java` et leurs voisins, même dossier ; le service d'émulation de carte : `android/app/src/nfctransfer/java/ca/erplibre/home/nfctransfer/TransferHceService.java`
- Wi-Fi Direct : `WifiPump.java`, `WifiHost.java`, `WifiClient.java`, `WifiAccess.java`, `LinkChoice.java` (purs, testables), même dossier ; la radio : `android/app/src/nfctransfer/java/ca/erplibre/home/nfctransfer/TransferRadio.java`

**Nom d'enregistrement :** `NfcTransferPlugin`.

Envoie une image ou une musique d'un téléphone ERPLibre à un autre tenu
contre lui, sans réseau. Le téléphone qui envoie répond comme une carte
(HCE) aux APDU de l'AID ERPLibre ; celui qui reçoit le lit en mode
lecteur. Aucun octet du fichier ne traverse le pont : les écrans passent
une URI et reçoivent des événements.

### API

| Méthode | Description |
|---------|-------------|
| `getStatus()` | `{ removed, nfc, hce, hceRouted, wifiDirect, wifiLocationOff, deviceName }` : `nfc` vaut `unsupported`, `off` ou `on` ; `hce` dit si le téléphone peut émuler une carte ; `hceRouted` si Android route l'AID vers le service de l'appli ; `wifiDirect` s'il peut se servir du Wi-Fi Direct maintenant (Android 10 ou plus, Wi-Fi activé, localisation activée sur Android 10 à 12), la permission mise à part ; `wifiLocationOff` si seule cette localisation l'en empêche ; `deviceName` le nom du téléphone (le nom d'appareil d'Android, sinon le modèle). Dans une version `-PnoNfcTransfer`, résout `removed: true` sans aucune capacité. |
| `openNfcSettings()` | Les réglages NFC du système, sinon les réglages sans fil ; rejette `no_settings`. |
| `prepareSend({ uri })` | Copie le fichier une seule fois dans `out/` du dossier de travail, sur son propre fil, et résout `{ sendId, name, mime, kind, size, reducible }`. `uri` est une URI `content://`, ou une URI `file://` ou un chemin absolu sous les fichiers, le cache de l'appli ou leurs jumeaux externes. `mime` et `kind` (`image` ou `audio`) sont lus dans les octets de la copie. Rejette `uri_not_allowed`, `read_failed`, `not_media`, `too_large` (au-delà de 512 Mio), `no_space` (la copie demande sa taille plus 8 Mio libres). Un nouveau fichier préparé supprime la copie précédente, sauf si elle est armée. Un `prepareSend` plus récent ou `cancelSend` coupe une copie encore en cours, de même qu'une source qui ne donne aucun octet pendant 30 s : cette copie rejette `read_failed`, et un fournisseur qui ne répond jamais ne retient aucun appel suivant. |
| `armSend({ sendId, verifyDevice, deviceName, wifiDirect })` | Offre le fichier préparé au prochain téléphone qui touche celui-ci, et demande à Android de préférer le service de carte de l'appli tant qu'elle est au premier plan. Un `deviceName` vide annonce le nom du téléphone. Armer de nouveau le même fichier ne garde sa session qu'avec les mêmes `verifyDevice`, nom et `wifiDirect` ; un changement annule cette session et arme à neuf. `wifiDirect` offre le Wi-Fi Direct au récepteur, gardé seulement quand le téléphone peut s'en servir et que la permission est accordée. Rejette `no_hce`, `unknown_send`. |
| `confirmCode({ sessionId, same })` | Avec `verifyDevice`, la réponse au code affiché pour cette session : `true` laisse passer les données, `false` l'annule, en avertit son récepteur à sa prochaine trame et garde la copie pour un autre armement. L'identifiant d'une autre session ne change rien. |
| `cancelSend()` | Termine la session et arrête les nouvelles ; le récepteur en est averti à sa prochaine trame. La copie est supprimée une fois l'avertissement passé, ou tout de suite si aucune session n'était ouverte ; une copie préparée et jamais armée, ou laissée par un émetteur déjà parti, est supprimée tout de suite. |
| `restartSend()` | « Recommencer avec ce téléphone » : la session en cours se termine sans un mot et le contact du prochain téléphone en ouvre une nouvelle. |
| `startReceive({ maxBytes, thresholdBytes, deviceName, verifyDevice })` | Mode lecteur actif tant que l'appli est au premier plan. Sur Android 7 à 9, demande d'abord la permission de stockage, avant tout contact. Rejette `nfc_unsupported`, `nfc_off`, `storage_denied`. Une session déjà en cours (l'écran quitté puis remonté) est gardée ; `verifyDevice` s'applique à ses décisions à venir. |
| `stopReceive()` | Mode lecteur coupé ; une session en cours attend son prochain contact. |
| `decide({ sessionId, accept, link, codeSame })` | La réponse de l'utilisateur à l'offre de cette session. L'identifiant d'une autre session ne change rien. `codeSame` confirme d'abord le code de cette session ; avec `verifyDevice`, une acceptation sans lui est ignorée. Un `link` `wifi` sans la permission du Wi-Fi Direct part en `nfc`. |
| `cancelReceive({ sessionId })` | Annule cette session : ses fichiers sont supprimés et l'émetteur en est averti tout de suite ou au prochain contact. |
| `replaceReceive({ sessionId })` | Après `waiting other_sender` : abandonne cette session et ses fichiers ; le prochain contact en ouvre une nouvelle. |
| `pickFile()` | Le sélecteur de documents d'Android pour une image ou un son ; résout `{ uri }` avec un droit de lecture, ou `{ cancelled: true }`. |
| `wifiPermission()` | `{ state }`, `granted` ou `denied`, pour le Wi-Fi Direct : `NEARBY_WIFI_DEVICES` dès Android 13, la localisation précise sur Android 10 à 12 (l'approximative seule vaut `denied`), toujours `denied` avant Android 10. Rien n'est demandé. |
| `requestWifiPermission()` | Demande cette permission sauf si elle est accordée (l'alias de localisation liste la précise et l'approximative ensemble, comme Android 12 l'exige) et résout `{ state }` comme `wifiPermission`. La boîte de dialogue met l'appli en pause. |
| `getState()` | `{ send, receive }`, chacun `{ sessionId, state, reason, done, total, peerName, code, wifiReason }` (receive ajoute `offer` et `accepted`) ou `null` ; le rôle receive est `null` sauf si sa session est en cours, si bien qu'une session refusée, remplacée ou terminée ne s'affiche plus ; `state` est le type du dernier événement du rôle, `armed` ou `waiting` avant le premier. |
| Événement `transfer` | `{ type, role, … }` : `connected` (`sessionId`, `peerName`, `code`, `resumed`), `offer` (l'offre vérifiée : `name`, `mime`, `family`, `size`, `peerName`, `code`, `tooLarge`, `wifiOffered`, `suggestedLink`, `wifiReason`), `waiting` (`reason`), `progress` (`done`, `total`, `link`, au plus toutes les 200 ms et au dernier segment), `link` (`link`, `fallback`, `reason` : `wifi` dès qu'un lien Wi-Fi Direct porte les segments, `nfc` avec `fallback` vrai quand le NFC prend le relais, `nfc` avec une `reason` quand un fichier au-delà du seuil du récepteur passe par le NFC dès le départ), `done` (`name`, `mime`, `uri`), `failed` (`reason`), `cancelled` (`byPeer`), `refused` (émetteur). Non retenu : un écran qui monte ou reprend appelle `getState()`. |

Toutes les méthodes sauf `getStatus` rejettent `removed` dans une version
construite avec `-PnoNfcTransfer`. `failureOf(e)` lit un code de rejet
comme un `TransferFailure` (`no_activity`, `no_settings`, `no_picker` et
`unknown_send` compris), sinon `unknown`.

### Émetteur

- L'armement dure tant que l'activité est au premier plan. Une pause
  arrête les nouvelles sessions et retire la préférence d'AID ; un
  transfert en cours continue (un appel téléphonique ne le détruit pas),
  et l'émetteur reste armé pour la reprise. Deux minutes après que
  l'utilisateur a armé, les nouvelles sessions s'arrêtent aussi, de même
  qu'une fois une session terminée (envoyée, refusée, annulée, échouée).
- Dès Android 15 (API 35), tant qu'un émetteur est dans son emplacement,
  l'activité au premier plan et le téléphone hors réception, le téléphone
  ne cherche aucune puce (`setDiscoveryTechnology`, recherche coupée,
  écoute gardée) : un récepteur dont le mode lecteur s'est coupé (écran
  verrouillé, app en arrière-plan) écoute comme une carte, et un émetteur
  qui cherche le lirait comme une puce, sous le dialogue de puce inconnue
  d'Android. Avant Android 15, seul le mode lecteur coupe la recherche, et
  il coupe aussi l'émulation de carte : la recherche reste celle d'Android.
- Une reprise n'est pas un armement : elle ne rouvre les nouvelles
  sessions que si la pause les avait arrêtées, avec la même échéance de
  deux minutes et le même compte de poignées de main non acceptées. Un
  armement échu (`arm_expired`), à sa limite (`too_many_attempts`) ou
  dont la session s'est terminée reste coupé jusqu'à `armSend`.
- Une annulation garde l'émetteur jusqu'à ce que son récepteur ait reçu
  `CANCEL_S` ou que la session ait expiré, puis supprime la copie ; une
  annulation par un code différent garde la copie.
- `armSend` sur l'émetteur d'un autre fichier termine cet émetteur sans
  événement : l'écran ne voit que les événements du fichier qu'il a armé.

### Récepteur et mode lecteur

- Le mode lecteur lit NFC-A et NFC-B sans vérification NDEF, avec une
  vérification de présence chaque seconde ; il n'est actif que pendant la
  réception et tant que l'activité est au premier plan, jamais pour un
  émetteur (il arrêterait l'émulation de carte du même téléphone).
- Chaque puce se connecte sur le fil binder du NFC (`IsoDepLink`, délai de
  3 s) et mène un contact sur un fil dédié ; une puce pendant un contact
  est ignorée. Le contact sélectionne l'AID puis, quand le téléphone prend
  en charge les APDU étendus, sonde des trames de 2048 octets ; tout échec
  de la sonde reconnecte et continue avec des trames de 256 octets. Une
  sonde qui perd la puce termine le contact, et les contacts suivants de
  cette session ne sondent plus et prennent des trames de 256 octets.
- Une session qui attend son utilisateur ou le prochain contact reste ;
  une session terminée garde sa dernière trame jusqu'à ce que l'émetteur
  y ait répondu.

### Wi-Fi Direct

- Android 10 (API 29) et plus seulement : avant, rejoindre un groupe
  demande au propriétaire d'accepter une invitation à l'écran, et le
  transfert reste en NFC. Android 10 à 12 demandent aussi la localisation
  activée.
- Le récepteur le propose pour un fichier strictement au-delà de son
  propre seuil, quand le bonjour de l'émetteur l'offre (l'émetteur armé
  avec `wifiDirect`) et que ce téléphone peut s'y joindre. Son
  acceptation porte le lien ; le récepteur demande ensuite les
  identifiants par NFC (`WAIT` pendant que le groupe se forme).
- L'émetteur possède un groupe au nom aléatoire (`DIRECT-EL-` et quatre
  caractères) et au mot de passe aléatoire de 16 caractères, non
  persistant, et une prise serveur liée à la seule adresse du propriétaire
  du groupe. Les identifiants voyagent scellés avec la clé de la session.
  La première trame d'une connexion doit l'être aussi, en moins de 5 s ;
  toute autre connexion est fermée sans rien recevoir, et l'émetteur
  attend la bonne 30 s. Une connexion venue d'une adresse du téléphone
  émetteur lui-même, d'où ses autres applis atteignent le port, est
  fermée aussitôt sans être lue : des connexions muettes ne peuvent pas
  retenir celle du récepteur jusqu'à ce qu'il renonce au Wi-Fi Direct.
- Les mêmes segments scellés qu'en NFC, CRC32 compris, partent au plus 64
  en avance sur le dernier accusé de réception du récepteur (un tous les
  32 segments) ; un contrôle raté reçoit un accusé négatif et l'émetteur
  réécrit depuis ce segment. Les lectures expirent après 10 s.
- Pendant que le Wi-Fi Direct porte la session, un contact NFC ne fait
  que la garder en vie, et les téléphones peuvent s'éloigner sans
  « téléphones éloignés ». Un refus, un groupe qui ne se forme pas, une
  connexion ou une prise qui échoue fait abandonner le Wi-Fi Direct pour
  la session : un événement `link` `nfc` avec `fallback`, et le contact
  NFC suivant demande le premier segment manquant. Le groupe est retiré
  des deux côtés à la fin, en cas d'échec, d'annulation, d'expiration et
  de relais.
- Un fichier au-delà du seuil du récepteur que le Wi-Fi Direct ne peut
  pas porter passe par le NFC sans question ni attente, et les deux
  écrans disent pourquoi : le récepteur est sous Android 9 ou moins
  (`receiver_old`), n'a pas de Wi-Fi Direct (`no_wifi_direct`), a son
  Wi-Fi coupé (`wifi_off`) ou sa localisation coupée sur Android 10 à 12
  (`location_off`), a refusé la permission (`permission`), ou l'émetteur
  n'offre pas le Wi-Fi Direct (`sender_cannot`). Le récepteur écrit cette
  raison au deuxième octet de son `ACCEPT`, après le lien ; l'émetteur
  refuse un `ACCEPT` dont l'octet sort de cette liste fermée, ou qui donne
  une raison avec le Wi-Fi Direct.

### Ce qui est stocké où

- Le dossier de travail est `getNoBackupFilesDir()/nfctransfer` : privé,
  hors des sauvegardes, jamais vidé par Android quand le stockage manque.
  `out/` contient les copies de l'émetteur (`<sendId>.bin`), `in/` les
  segments chiffrés du récepteur et, pendant la vérification finale, le
  fichier déchiffré. Les clés et la liste des segments reçus ne vivent
  qu'en mémoire.
- Au démarrage, le plugin supprime chaque fichier de `out/` et `in/` dont
  la session n'existe plus. Un planificateur vérifie toutes les 30 s et
  termine les sessions inactives depuis 10 minutes, d'un côté comme de
  l'autre, sans contact nécessaire.
- Un fichier vérifié va dans les images ou la musique du téléphone
  (`Pictures/ERPLibre/Reçus/`, `Music/ERPLibre/Reçus/`) ; les deux
  téléphones vibrent 200 ms à la fin.

### Modèle de menace

- Le chiffrement protège le contenu d'une écoute passive et de quiconque
  n'a pas fait l'échange.
- Sans `verifyDevice`, rien n'authentifie l'autre téléphone : les quelques
  centimètres de portée du NFC, l'écran déverrouillé de l'émetteur au
  premier plan et la confirmation du récepteur sont la seule protection,
  et un intermédiaire à portée passe inaperçu.
- Avec `verifyDevice`, sur l'un ou l'autre téléphone, un intermédiaire
  qui fait son propre échange avec chaque téléphone ne passe qu'une
  tentative sur 10 000. Il peut calculer le code de l'émetteur dès sa
  réponse à une nouvelle poignée de main : l'émetteur, quel que soit son
  propre réglage, répond donc à trois poignées de main au plus par
  armement qui ne sont pas acceptées (et, avec son propre
  `verifyDevice`, confirmées) ; d'autres tentatives exigent un nouvel
  armement par son utilisateur.
- Un relais qui transmet les trames sans les changer n'est pas détecté
  par le code, avec ou sans `verifyDevice`, mais il ne lit rien : les clés
  restent entre les deux téléphones.

<!-- [en] -->

## ShizukuPlugin

**Files:**
- TS bridge: `src/plugins/shizukuPlugin.ts`
- Java implementation: `android/app/src/main/java/ca/erplibre/home/ShizukuPlugin.java`
- Status rule and constants, pure and testable: `android/app/src/main/java/ca/erplibre/home/ShizukuMath.java`
- The bridge to the Shizuku library: `android/app/src/shizuku/java/ca/erplibre/home/ShizukuBridge.java`;
  its stub of a `-PnoShizuku` build: `android/app/src/noshizuku/java/ca/erplibre/home/ShizukuBridge.java`
- The shell service and its protocol: `android/app/src/shizuku/java/ca/erplibre/home/ShellService.java`,
  `android/app/src/main/java/ca/erplibre/home/ShellProtocol.java`, `ShellRun.java`
- The port reading, pure and testable: `android/app/src/main/java/ca/erplibre/home/PortsMath.java`;
  the interfaces: `NetworkLinks.java`
- The memory and processor reading, pure and testable: `android/app/src/main/java/ca/erplibre/home/TopMath.java`
- The package dump reading, pure and testable: `android/app/src/main/java/ca/erplibre/home/PackageDumpMath.java`
- Callers: Options › Security › Extended access through Shizuku, Phone ports, App audit; Options › Resources › Rankings

**Registration name:** `ShizukuPlugin`.

Shizuku is a free app that lends other apps the rights of the adb shell
while it runs. The plugin reads its state and asks for its permission; it
never calls the Shizuku library itself, only `ShizukuBridge`, which the
build picks.

### API

| Method | Description |
|--------|-------------|
| `getShizuku()` | Resolves `{ inBuild, status, uid, version }`. `uid` (2000 through debugging, 0 as root) and `version` are those of the Shizuku server once granted, else null. |
| `requestShizuku()` | Resolves the state at once when `granted`; otherwise opens Shizuku's permission dialog and resolves the state read after the answer, after Shizuku stops, or after 60 s. Rejects `removed`, `not_running` or `unsupported`. |
| `openShizuku()` | Starts the Shizuku app. Rejects `not_installed` (hidden by the package visibility gate, or absent) or `open_failed`. |
| `readPorts()` | Resolves `ShellPorts`: `{ source, error, names, sockets, apps, unnamed, truncated, incomplete, readAt }`, each listening socket with its owner (`package`, `system`, `removed`, `tethering`, `unknown`), exposure and TCP risk rule, and one row per owner with its connections. `names` is `read`, `option_off` (« See every installed app » off: no package list read, no app named) or `unread`. Rejects a status other than `granted`, `bind_failed` or `read_failed`. |
| `readTop()` | Resolves `ShellTop`: `{ cpuSource, cpuCapacity, cpu, ramKind, ram, totalRamKb, usedRamKb, ramSumKb, error, names, readAt }`, the first 15 ranks `{ name, label, value, processes }` of the processor (percent of one core) and of the memory (kB), each process folded into its package. `cpuSource` is `top`, `cpuinfo` or null, `ramKind` `PSS`, `RSS` or null. With `names` `option_off` (« See every installed app » off), the apps the package visibility gate hides merge into one rank named `""` before the 15 are kept. Rejects as `readPorts()`. |
| `readPackages()` | Resolves `ShellPackages`: `{ read, error, apps, readAt }`, the packages of this app's Android user that the package visibility gate hides, that are hidden on the phone, or that hold a sensitive permission granted by default, each `{ packageName, label, uid, system, source, installer, hiddenByGate, hiddenOnPhone, sharedUser, defaultGranted }` with permission groups; a package hidden on the phone is never `hiddenByGate`. `read` is false when the dump lacks its section, fails, or does not list this app. Rejects `option_off` when « See every installed app » is off, before Shizuku is called, then as `readPorts()`. |
| `addListener("shizukuState", fn)` | `fn` receives the state each time Shizuku's binder comes or dies and each time the user answers the dialog. |

### The shell service

A reading runs in `ShellService`, a Shizuku user service: the APK's code
in a process of its own under the shell's uid (2000), started by
`ShizukuBridge.call` (tag `erplibre-shell`, `daemon(false)`, version
`ShellProtocol.VERSION`) and ended by `release`. It is a hand-written
`Binder`, no AIDL: a transaction carries the interface token and two ints,
an op (`OP_PORTS`, `OP_TOP`, `OP_PACKAGES`) and its argument (`FLAG_PACKAGES`, a user id); the reply carries no
exception and one JSON string. The service reads no string from the app:
each op runs only the fixed commands of its parser.

| Op | Commands, in order |
|----|--------------------|
| `OP_PORTS` | `ss -tuanpe`, else `netstat -tuanWep`, else `cat /proc/net/{tcp,tcp6,udp,udp6}`; with `FLAG_PACKAGES`, `cmd package list packages -U`, else `pm list packages -U`; then `ps -A -o UID,PID,USER,NAME` |
| `OP_TOP` | `top -b -n 1 -o PID,USER,%CPU,%MEM,RES,NAME`, else `dumpsys cpuinfo`; then `dumpsys meminfo` (60 s); then `ps -A -o UID,PID,USER,NAME` when an entry was read |
| `OP_PACKAGES` | `dumpsys -t 55 package packages` (60 s), else, when it ends with 0 without its `Packages:` header, `dumpsys -t 55 package` (60 s); then `cmd package list packages -i -U --user N`, else `pm`, else both without `-i`; then `cmd package list packages --apex-only -U --user N`, else `pm`; then `cmd package list packages -s -u -U --user N`, else `pm` |

ss is skipped when it says netlink is refused; ss and netstat serve only
with code 0 and at least one socket; /proc/net serves even empty, once one
of its files printed its table header, and a file neither read nor absent
marks the reading `incomplete`. The
parsing happens in the shell process (`PortsMath`, the port of ERPLibre's
TODO › Mobile [19]), so that only compact JSON crosses the binder; a reply
over 200,000 characters answers `too_large`, an unknown op `bad_op`, a
failure `failed`. `ShellRun` reads stdout and stderr apart, 30 s per
command, 4 Mi characters per stream, and returns at the deadline even when
a background job keeps a pipe open. The app process then names each owner,
reads the interfaces through `NetworkInterface` (a link-local socket is
exposed on a Wi-Fi, tethering or Ethernet link, local on mobile data or a
VPN, and of unknown exposure, never local, on another link or when the
interfaces are unread) and applies the option « See every installed
app ». ss output splits on "\n" only, and its owner's uid is read after
the `users:((…))` section, whose process names ss prints unescaped.

For `OP_TOP` (`TopMath`, the port of TODO › Mobile [18]), cpuinfo serves
when top refuses its options or lists no process; meminfo is skipped when
neither top nor cpuinfo answers, and reads its PSS section before its RSS
one. The shell answers every rank: the app process merges the hidden apps
first, then keeps 15, so that a hidden app never pushes a visible rank
out. ps gives each entry its uid by pid, when it lists the pid under the
same name: an app id of 10000 or more is an app's process; an unknown uid
falls back to a dotted name, the side that hides.

For `OP_PACKAGES` (`PackageDumpMath`), the dump of several megabytes is
read line by line (`ShellRunner.lines`, a reader thread that keeps no
line) to its end, and only its `Packages:` section gives packages.
dumpsys prints an app's version name as it is, so an app can write lines
into the dump, a section header included: dumpsys prints `pkgFlags=` and
the `User N:` lines after the version name, so the real end of the app's
block follows a header it writes. Any line that is not indented other
than `Hidden system packages:` (then `Shared users:` in the whole dump,
after which the rest is not parsed), a known header twice or not followed
by its first block (`  Package [` or `  SharedUser [`), a hidden system
block whose `pkgFlags=` lacks `SYSTEM`, a `*** SERVICE` line, a package
twice, a block without its `User N:` line, a field given twice with two
values or a `sharedUser=` line after the block's `versionName=` line
(dumpsys prints it before) makes the reading `dump_malformed`. The
packages must then match `pm list packages -i -U --user N`: a listed
package missing from the dump or hidden in it, a dumped one the list does
not know (unless hidden on the phone, which the list leaves out, or an
APEX module), or another app id makes it `list_mismatch`. dumpsys prints
`installerPackageName=` only when set, so an app can write one: the
installer kept is the one the list and the dump both name, else none, and
the source then reads `unknown`, never a store the list did not confirm;
a phone that refuses `-i` lists without it, and no installer is
confirmed. Likewise a package reads `system` only when its `pkgFlags=`
and `pm list packages -s -u -U --user N` both say so: a listed package
for which they disagree makes the reading `list_mismatch`, and without
that list no package reads `system`. For the user
given, each package keeps its flags, its installer,
whether it is installed and hidden, whether it shares its user id
(`sharedUser=`), and its granted sensitive permissions flagged
`GRANTED_BY_DEFAULT`, `SYSTEM_FIXED` or `POLICY_FIXED`, as groups; a
package not installed for that user is dropped. The section prints the
runtime permissions of a package with a shared user id under its shared
user, which it does not print: such a package reads `sharedUser` and no
default grant, shown as « not read ». The shell's JSON leaves out every
field at its default, about 70 characters a package, so that two thousand
packages fit under `MAX_REPLY_CHARS`. The app process then keeps the
packages the gate hides, those hidden on the phone and those granted by
default; an app the audit already lists gets its default grants on its
own line, not a second one.

### States

In this order (`ShizukuMath.status`): `removed` in a `-PnoShizuku` build;
with a live binder, `unsupported` (a server older than Shizuku 11),
`granted`, `denied` (Shizuku refuses without asking again) or
`not_granted`; without one, `not_running` when the Shizuku app
(`moe.shizuku.privileged.api`) is installed, else `not_installed`. A live
binder wins over the package check, so a Shizuku under another package name
still reads as running.

### Implementation

- Shizuku calls its listeners on the main looper, at once when its binder
  is already there: the plugin only posts the read to `stateExec`, a single
  thread, which sends `shizukuState` and resolves the pending requests.
- A state read polls `pingBinder` every 100 ms for up to 1.5 s when Shizuku
  is installed, as its binder reaches a freshly started app a moment later.
- Every `Shizuku.*` call sits inside `catch (RuntimeException)`: the library
  throws `IllegalStateException` without a binder, and turns a binder that
  dies mid-call into a bare `RuntimeException`; the state then reads
  `not_running`.
- `readExec`, a pool of 3 threads, runs the shell readings, so that a long
  reading never delays the state of a page. The bind of the shell service
  is made once, under a lock; its callbacks come on the main looper and
  take no lock.
- `-PnoShizuku` compiles the stub instead: the same static methods, no
  Shizuku class, the state `removed`; `src/noshizuku/AndroidManifest.xml`
  removes the provider, the permission and the meta-data.

<!-- [fr] -->

## ShizukuPlugin

**Fichiers :**
- Pont TS : `src/plugins/shizukuPlugin.ts`
- Implémentation Java : `android/app/src/main/java/ca/erplibre/home/ShizukuPlugin.java`
- Règle des états et constantes, pures et testables : `android/app/src/main/java/ca/erplibre/home/ShizukuMath.java`
- Le pont vers la bibliothèque Shizuku : `android/app/src/shizuku/java/ca/erplibre/home/ShizukuBridge.java` ;
  sa souche d'une construction `-PnoShizuku` : `android/app/src/noshizuku/java/ca/erplibre/home/ShizukuBridge.java`
- Le service shell et son protocole : `android/app/src/shizuku/java/ca/erplibre/home/ShellService.java`,
  `android/app/src/main/java/ca/erplibre/home/ShellProtocol.java`, `ShellRun.java`
- La lecture des ports, pure et testable : `android/app/src/main/java/ca/erplibre/home/PortsMath.java` ;
  les interfaces : `NetworkLinks.java`
- La lecture de la mémoire et du processeur, pure et testable : `android/app/src/main/java/ca/erplibre/home/TopMath.java`
- La lecture du vidage des paquets, pure et testable : `android/app/src/main/java/ca/erplibre/home/PackageDumpMath.java`
- Appelants : Options › Sécurité › Accès étendu par Shizuku, Ports du téléphone, Audit des applis ; Options › Ressources › Classements

**Nom d'enregistrement :** `ShizukuPlugin`.

Shizuku est une appli libre qui prête à d'autres applis les droits du shell
adb tant qu'elle tourne. Le plugin lit son état et demande son accord ; il
n'appelle jamais la bibliothèque Shizuku lui-même, seulement
`ShizukuBridge`, que la construction choisit.

### API

| Méthode | Description |
|---------|-------------|
| `getShizuku()` | Rend `{ inBuild, status, uid, version }`. `uid` (2000 par le débogage, 0 en root) et `version` sont ceux du serveur de Shizuku une fois autorisé, sinon null. |
| `requestShizuku()` | Rend l'état aussitôt s'il vaut `granted` ; sinon ouvre le dialogue d'autorisation de Shizuku et rend l'état lu après la réponse, après l'arrêt de Shizuku, ou après 60 s. Rejette `removed`, `not_running` ou `unsupported`. |
| `openShizuku()` | Lance l'appli Shizuku. Rejette `not_installed` (cachée par la visibilité des paquets, ou absente) ou `open_failed`. |
| `readPorts()` | Rend `ShellPorts` : `{ source, error, names, sockets, apps, unnamed, truncated, incomplete, readAt }`, chaque socket à l'écoute avec son propriétaire (`package`, `system`, `removed`, `tethering`, `unknown`), son exposition et sa règle de risque TCP, et une ligne par propriétaire avec ses connexions. `names` vaut `read`, `option_off` (« Voir toutes les applis installées » coupée : aucune liste de paquets lue, aucune appli nommée) ou `unread`. Rejette un état autre que `granted`, `bind_failed` ou `read_failed`. |
| `readTop()` | Rend `ShellTop` : `{ cpuSource, cpuCapacity, cpu, ramKind, ram, totalRamKb, usedRamKb, ramSumKb, error, names, readAt }`, les 15 premiers rangs `{ name, label, value, processes }` du processeur (pour cent d'un cœur) et de la mémoire (Ko), chaque processus replié sur son paquet. `cpuSource` vaut `top`, `cpuinfo` ou null, `ramKind` `PSS`, `RSS` ou null. Avec `names` à `option_off` (« Voir toutes les applis installées » coupée), les applis que la visibilité des paquets cache se fondent en un rang nommé `""` avant que les 15 soient gardés. Rejette comme `readPorts()`. |
| `readPackages()` | Rend `ShellPackages` : `{ read, error, apps, readAt }`, les paquets de l'utilisateur Android de l'appli que la visibilité des paquets cache, qui sont masqués sur le téléphone ou qui ont une permission sensible accordée d'office, chacun `{ packageName, label, uid, system, source, installer, hiddenByGate, hiddenOnPhone, sharedUser, defaultGranted }` avec des groupes de permissions ; un paquet masqué sur le téléphone n'est jamais `hiddenByGate`. `read` vaut false quand le vidage n'a pas sa section, échoue ou ne liste pas l'appli elle-même. Rejette `option_off` quand « Voir toutes les applis installées » est coupée, avant d'appeler Shizuku, puis comme `readPorts()`. |
| `addListener("shizukuState", fn)` | `fn` reçoit l'état chaque fois que le binder de Shizuku arrive ou meurt, et chaque fois que l'utilisateur répond au dialogue. |

### Le service shell

Un relevé tourne dans `ShellService`, un service utilisateur de Shizuku :
le code de l'APK dans un processus à lui sous l'uid du shell (2000),
démarré par `ShizukuBridge.call` (étiquette `erplibre-shell`,
`daemon(false)`, version `ShellProtocol.VERSION`) et terminé par
`release`. C'est un `Binder` écrit à la main, sans AIDL : une transaction
porte le jeton d'interface et deux entiers, une opération (`OP_PORTS`, `OP_TOP`, `OP_PACKAGES`) et
son argument (`FLAG_PACKAGES`, un numéro d'utilisateur) ; la réponse porte l'absence d'exception et
une chaîne JSON. Le service ne lit aucune chaîne de l'appli : chaque
opération ne lance que les commandes fixes de son analyseur.

| Opération | Commandes, dans l'ordre |
|-----------|-------------------------|
| `OP_PORTS` | `ss -tuanpe`, sinon `netstat -tuanWep`, sinon `cat /proc/net/{tcp,tcp6,udp,udp6}` ; avec `FLAG_PACKAGES`, `cmd package list packages -U`, sinon `pm list packages -U` ; puis `ps -A -o UID,PID,USER,NAME` |
| `OP_TOP` | `top -b -n 1 -o PID,USER,%CPU,%MEM,RES,NAME`, sinon `dumpsys cpuinfo` ; puis `dumpsys meminfo` (60 s) ; puis `ps -A -o UID,PID,USER,NAME` quand une entrée a été lue |
| `OP_PACKAGES` | `dumpsys -t 55 package packages` (60 s), sinon, quand il finit par 0 sans son en-tête `Packages:`, `dumpsys -t 55 package` (60 s) ; puis `cmd package list packages -i -U --user N`, sinon `pm`, sinon les deux sans `-i` ; puis `cmd package list packages --apex-only -U --user N`, sinon `pm` ; puis `cmd package list packages -s -u -U --user N`, sinon `pm` |

ss est écarté quand il dit que netlink est refusé ; ss et netstat ne servent
qu'avec le code 0 et au moins une socket ; /proc/net sert même vide, dès
qu'un de ses fichiers a écrit l'en-tête de sa table, et un fichier ni lu ni
absent rend la lecture `incomplete`.
L'analyse se fait dans le processus shell (`PortsMath`, le portage de TODO
› Mobile [19] d'ERPLibre), si bien que seul un JSON compact traverse le
binder ; une réponse de plus de 200 000 caractères rend `too_large`, une
opération inconnue `bad_op`, un échec `failed`. `ShellRun` lit la sortie et
les erreurs à part, 30 s par commande, 4 Mi caractères par flux, et rend la
main au délai même quand une tâche de fond garde un tube ouvert. Le
processus de l'appli nomme ensuite chaque propriétaire, lit les interfaces
par `NetworkInterface` (une socket de lien local est exposée sur un lien
Wi-Fi, de partage de connexion ou Ethernet, locale sur les données mobiles
ou un VPN, et d'exposition inconnue, jamais locale, sur un autre lien ou
quand les interfaces ne se lisent pas) et applique l'option « Voir toutes
les applis installées ». La sortie de ss se coupe sur « \n » seulement, et
l'uid du propriétaire se lit après la section `users:((…))`, dont ss écrit
les noms de processus sans rien échapper.

Pour `OP_TOP` (`TopMath`, le portage de TODO › Mobile [18]), cpuinfo sert
quand top refuse ses options ou ne liste aucun processus ; meminfo est
sauté quand ni top ni cpuinfo ne répond, et lit sa section PSS avant sa
section RSS. Le shell rend tous les rangs : le processus de l'appli fond
d'abord les applis cachées, puis en garde 15, si bien qu'une appli cachée
ne pousse jamais un rang visible hors de la liste. ps donne à chaque
entrée son uid par pid, quand il liste ce pid sous le même nom : un app id
de 10000 ou plus est le processus d'une appli ; un uid inconnu se rabat sur
un nom à point, le côté qui cache.

Pour `OP_PACKAGES` (`PackageDumpMath`), le vidage de plusieurs mégaoctets
se lit ligne à ligne (`ShellRunner.lines`, un fil de lecture qui ne garde
aucune ligne) jusqu'à sa fin, et seule sa section `Packages:` donne des
paquets. dumpsys écrit le nom de version d'une appli tel quel, si bien
qu'une appli peut écrire des lignes dans le vidage, un en-tête de section
compris : dumpsys imprime `pkgFlags=` et les lignes `User N:` après le nom
de version, si bien que la vraie fin du bloc de l'appli suit un en-tête
qu'elle écrit. Toute ligne non indentée autre que
`Hidden system packages:` (puis `Shared users:` dans le vidage complet,
après lequel le reste ne s'analyse pas), un en-tête connu deux fois ou
non suivi de son premier bloc (`  Package [` ou `  SharedUser [`), un bloc
système caché dont `pkgFlags=` n'a pas `SYSTEM`, une ligne `*** SERVICE`,
un paquet deux fois, un bloc sans sa ligne `User N:`, un champ donné deux
fois avec deux valeurs ou une ligne `sharedUser=` après la ligne
`versionName=` du bloc (dumpsys l'imprime avant) rend la lecture
`dump_malformed`. Les paquets doivent ensuite concorder avec
`pm list packages -i -U --user N` : un paquet listé absent du vidage ou
masqué dans celui-ci, un paquet du vidage que la liste ne connaît pas
(sauf masqué sur le téléphone, ce que la liste omet, ou module APEX) ou un
autre app id la rend `list_mismatch`. dumpsys n'imprime
`installerPackageName=` que s'il est défini, si bien qu'une appli peut en
écrire un : l'installateur gardé est celui que la liste et le vidage
nomment tous deux, sinon aucun, et la source se lit alors `unknown`,
jamais un magasin que la liste n'a pas confirmé ; un téléphone qui refuse
`-i` liste sans lui, et aucun installateur n'est confirmé. De même, un
paquet ne se lit `system` que si son `pkgFlags=` et
`pm list packages -s -u -U --user N` le disent tous deux : un paquet listé
pour lequel ils divergent rend la lecture `list_mismatch`, et sans cette
liste aucun paquet ne se lit `system`. Pour
l'utilisateur donné,
chaque paquet garde ses drapeaux, son installateur, s'il est installé et
masqué, s'il partage son identifiant d'utilisateur (`sharedUser=`), et ses
permissions sensibles accordées marquées `GRANTED_BY_DEFAULT`,
`SYSTEM_FIXED` ou `POLICY_FIXED`, en groupes ; un paquet non installé pour
cet utilisateur est écarté. La section imprime les permissions d'un paquet
à identifiant partagé sous son utilisateur partagé, qu'elle n'imprime pas :
un tel paquet se lit `sharedUser`, sans accord d'office, affiché « non
lues ». Le JSON du shell omet tout champ à sa valeur par défaut, environ
70 caractères par paquet, si bien que deux mille paquets tiennent sous
`MAX_REPLY_CHARS`. Le processus de l'appli
garde ensuite les paquets que le filtre cache, ceux masqués sur le
téléphone et ceux accordés d'office ; une appli que l'audit liste déjà
reçoit ses accords d'office sur sa propre ligne, pas une seconde.

### États

Dans cet ordre (`ShizukuMath.status`) : `removed` dans une construction
`-PnoShizuku` ; avec un binder vivant, `unsupported` (un serveur antérieur à
Shizuku 11), `granted`, `denied` (Shizuku refuse sans plus demander) ou
`not_granted` ; sans binder, `not_running` quand l'appli Shizuku
(`moe.shizuku.privileged.api`) est installée, sinon `not_installed`. Un
binder vivant l'emporte sur le paquet : un Shizuku sous un autre nom de
paquet se lit quand même comme lancé.

### Fonctionnement

- Shizuku appelle ses écouteurs sur la boucle principale, aussitôt quand son
  binder est déjà là : le plugin ne fait que confier la lecture à
  `stateExec`, un seul fil, qui envoie `shizukuState` et rend les demandes en
  attente.
- Une lecture de l'état interroge `pingBinder` toutes les 100 ms pendant au
  plus 1,5 s quand Shizuku est installé, son binder rejoignant une appli
  qui vient de démarrer un instant plus tard.
- Chaque appel `Shizuku.*` est sous `catch (RuntimeException)` : la
  bibliothèque lève `IllegalStateException` sans binder, et change un binder
  qui meurt pendant l'appel en `RuntimeException` nue ; l'état se lit alors
  `not_running`.
- `readExec`, un groupe de 3 fils, lance les relevés du shell, si bien
  qu'un long relevé ne retarde jamais l'état d'une page. Le service shell
  est lié une seule fois, sous un verrou ; ses rappels arrivent sur la
  boucle principale et ne prennent aucun verrou.
- `-PnoShizuku` compile la souche à la place : les mêmes méthodes statiques,
  aucune classe de Shizuku, l'état `removed` ; `src/noshizuku/AndroidManifest.xml`
  retire le fournisseur, la permission et la meta-data.

<!-- [en] -->
## BuildInfoPlugin

What the APK knows of its own build, for the « Software status » page
(`/about`, opened from the home page's clock). Constants only: no
permission, no I/O.

### API

| Method | Description |
|--------|-------------|
| `get()` | Returns `{ versionName, versionCode, buildType, debug, commit, branch, dirty, switches }`: `buildType` is `"debug"` or `"release"`; `commit`, `branch` and `dirty` are `BuildConfig.GIT_COMMIT`, `GIT_BRANCH` and `GIT_DIRTY`, which `android/app/build.gradle` reads from git (`""` when git could not tell); `switches` lists the Gradle switches of the build as typed (`-PlanCleartext`, `-PnoHibp`, `BUNDLE_SKIP_WHISPER=1`…), from `BuildInfoMath`. |

<!-- [fr] -->
## BuildInfoPlugin

Ce que l'APK sait de sa propre construction, pour la page « État du
logiciel » (`/about`, ouverte depuis l'heure de l'accueil). Des constantes
seulement : aucune permission, aucune entrée-sortie.

### API

| Méthode | Description |
|---------|-------------|
| `get()` | Rend `{ versionName, versionCode, buildType, debug, commit, branch, dirty, switches }` : `buildType` vaut `"debug"` ou `"release"` ; `commit`, `branch` et `dirty` sont `BuildConfig.GIT_COMMIT`, `GIT_BRANCH` et `GIT_DIRTY`, que `android/app/build.gradle` lit dans git (`""` quand git ne peut pas le dire) ; `switches` liste les commutateurs Gradle de la construction tels qu'ils se tapent (`-PlanCleartext`, `-PnoHibp`, `BUNDLE_SKIP_WHISPER=1`…), tirés de `BuildInfoMath`. |
