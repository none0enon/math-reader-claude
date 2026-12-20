// 完整备份的导出与导入线程。
// 导出：逐条从 IndexedDB 取出数据，写进一个不压缩的 ZIP，写在浏览器的私有磁盘空间（OPFS）；
// 不支持 OPFS 的浏览器退回到 Blob 拼接。
// 导入：先校验整个文件，再逐条写回 IndexedDB。
// 内存里始终只有正在处理的一条，线程结束后占用的内存全部归还。
'use strict';

const CHUNK_BYTES = 4 * 1024 * 1024;
const CHUNK_CHARS = 1024 * 1024;
const MAX_ZIP_BYTES = 0xffffffff;
const encoder = new TextEncoder();

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    return c;
});

function updateCrc(crc, bytes) {
    for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 0xff];
    return crc;
}

// 读出 Blob 的一段；用完调用 release 立即归还内存，不等垃圾回收
const readBytes = async (blob, start, end) => new Uint8Array(await blob.slice(start, Math.min(blob.size, end)).arrayBuffer());
const release = bytes => { bytes.buffer.transfer?.(0); };

// ---------- 输出 ----------
async function openDiskSink(directory, fileName) {
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle(directory, { create: true });
    const file = await folder.getFileHandle(fileName, { create: true });
    const access = await file.createSyncAccessHandle();
    await access.truncate(0);
    let end = 0;
    const writeAt = (bytes, at) => {
        for (let done = 0; done < bytes.length;) {
            const count = access.write(done ? bytes.subarray(done) : bytes, { at: at + done });
            if (!(count > 0)) throw new DOMException('Disk write failed', 'QuotaExceededError');
            done += count;
        }
    };
    return {
        append(bytes) { writeAt(bytes, end); end += bytes.length; },
        // 先留出位置，内容写完、算出校验值后再回填
        reserve(length) { const at = end; writeAt(new Uint8Array(length), at); end += length; return at; },
        fill(at, bytes) { writeAt(bytes, at); },
        async close() { await access.flush(); await access.close(); return null; }
    };
}

function openBlobSink() {
    const parts = [];
    return {
        append(bytes, source) { parts.push(source || new Blob([bytes])); },
        reserve() { return parts.push(null) - 1; },
        fill(at, bytes) { parts[at] = bytes; },
        async close() { return new Blob(parts, { type: 'application/zip' }); }
    };
}

// ---------- ZIP ----------
let sink = null, entries = [], offset = 0, current = null, stamp = null;

function zipHeader(signature, fields, name) {
    const header = new Uint8Array(4 + fields.reduce((n, [size]) => n + size, 0) + name.length);
    const view = new DataView(header.buffer);
    view.setUint32(0, signature, true);
    let at = 4;
    for (const [size, value] of fields) {
        if (size === 2) view.setUint16(at, value, true); else view.setUint32(at, value, true);
        at += size;
    }
    header.set(name, at);
    return header;
}

const UTF8_NAMES = 0x0800;
const commonFields = entry => [[2, 20], [2, UTF8_NAMES], [2, 0], [2, stamp.time], [2, stamp.date],
    [4, entry.crc], [4, entry.size], [4, entry.size], [2, entry.name.length], [2, 0]];

function beginEntry(path) {
    const name = encoder.encode(path);
    const header = 30 + name.length;
    current = { name, crc: -1, size: 0, offset, at: sink.reserve(header) };
    offset += header;
}

function writeBytes(bytes, source) {
    current.crc = updateCrc(current.crc, bytes);
    current.size += bytes.length;
    offset += bytes.length;
    if (offset > MAX_ZIP_BYTES) throw new Error('ZIP_TOO_LARGE');
    sink.append(bytes, source);
}

function writeText(text) {
    for (let at = 0; at < text.length;) {
        let end = Math.min(text.length, at + CHUNK_CHARS);
        // 不从代理对中间切开
        if (end < text.length && (text.charCodeAt(end - 1) & 0xfc00) === 0xd800) end--;
        writeBytes(encoder.encode(text.slice(at, end)));
        at = end;
    }
}

async function writeBlob(blob) {
    for (let at = 0; at < blob.size; at += CHUNK_BYTES) {
        const part = blob.slice(at, Math.min(blob.size, at + CHUNK_BYTES));
        writeBytes(new Uint8Array(await part.arrayBuffer()), part);
    }
}

function endEntry() {
    current.crc = (current.crc ^ -1) >>> 0;
    sink.fill(current.at, zipHeader(0x04034b50, commonFields(current), current.name));
    entries.push(current);
    const { size } = current;
    current = null;
    return size;
}

// ---------- IndexedDB ----------
let database = null;

function openDatabase() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open('mathReaderFiles');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function readRecord(key) {
    return new Promise((resolve, reject) => {
        const request = database.transaction('files', 'readonly').objectStore('files').get(key);
        request.onsuccess = () => resolve(request.result ? request.result.data : null);
        request.onerror = () => reject(request.error);
    });
}

function writeRecord(record) {
    return new Promise((resolve, reject) => {
        const transaction = database.transaction('files', 'readwrite');
        const failed = () => reject(transaction.error || new Error('IndexedDB write failed'));
        transaction.oncomplete = () => resolve();
        transaction.onerror = failed;
        transaction.onabort = failed;
        transaction.objectStore('files').put(record);
    });
}

// ---------- 长字符串 ----------
// metadata.json 里的批注图片可能有几百 MB，整份解析会同时占用原文和结果两份内存。
// 这里把超过 LONG_STRING_BYTES 的字符串值换成占位符，并记下它在文件中的位置；顺便去掉旧备份里的缩进。
const LONG_STRING_BYTES = 32 * 1024;
const QUOTE = 0x22, BACKSLASH = 0x5c;

async function compactJson(blob, marker) {
    let output = new Uint8Array(1024 * 1024), length = 0;
    const ranges = [];
    const reserve = extra => {
        if (length + extra <= output.length) return;
        const larger = new Uint8Array(Math.max(output.length * 2, length + extra));
        larger.set(output.subarray(0, length));
        output = larger;
    };
    let inString = false, escaped = false, skipping = false;
    let stringStart = 0, outputStart = 0;   // 当前字符串在文件和输出中的起点（引号之后）
    for (let base = 0; base < blob.size; base += CHUNK_BYTES) {
        const bytes = await readBytes(blob, base, base + CHUNK_BYTES);
        reserve(bytes.length + 64 * 1024);
        for (let i = 0; i < bytes.length; i++) {
            if (skipping && !escaped) {
                // 已确定是长字符串：直接跳到下一个引号或反斜杠
                const quote = bytes.indexOf(QUOTE, i);
                const end = quote < 0 ? bytes.length : quote;
                const slash = bytes.subarray(i, end).indexOf(BACKSLASH);
                i = slash < 0 ? end : i + slash;
                if (i >= bytes.length) break;
            }
            const byte = bytes[i];
            if (!inString) {
                if (byte <= 0x20) continue;
                output[length++] = byte;
                if (byte === QUOTE) { inString = true; stringStart = base + i + 1; outputStart = length; }
                continue;
            }
            if (byte === QUOTE && !escaped) {
                if (skipping) {
                    const placeholder = encoder.encode(marker + ranges.length);
                    ranges.push([stringStart, base + i]);
                    reserve(placeholder.length + bytes.length);
                    output.set(placeholder, length);
                    length += placeholder.length;
                }
                output[length++] = QUOTE;
                inString = skipping = false;
                continue;
            }
            escaped = byte === BACKSLASH && !escaped;
            if (skipping) continue;
            output[length++] = byte;
            if (length - outputStart > LONG_STRING_BYTES) { skipping = true; length = outputStart; }
        }
        release(bytes);
    }
    return { text: new TextDecoder().decode(output.subarray(0, length)), marker, ranges };
}

// ---------- 主线程调用的操作 ----------
const operations = {
    async open({ directory, fileName }) {
        const now = new Date();
        stamp = {
            time: (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2),
            date: ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()
        };
        try {
            sink = await openDiskSink(directory, fileName);
            return { onDisk: true };
        } catch (error) {
            console.warn('[backup] OPFS 不可用，改用 Blob 打包:', error);
            sink = openBlobSink();
            return { onDisk: false };
        }
    },
    begin({ name }) { beginEntry(name); },
    text({ text }) { writeText(text); },
    end() { return endEntry(); },
    async file({ name, data }) {
        beginEntry(name);
        if (data instanceof Blob) await writeBlob(data); else writeText(String(data));
        return endEntry();
    },
    // items: [{ key, value? }]；没有 value 的在这里逐条读取，读完即丢
    async records({ items }) {
        database = await openDatabase();
        const index = [];
        const unreadable = [];
        for (let i = 0; i < items.length; i++) {
            const { key } = items[i];
            let data = items[i].value;
            if (data === undefined) {
                try { data = await readRecord(key); } catch (error) {
                    console.warn('[backup] 记录读取失败:', key, error);
                    unreadable.push(String(key));
                    data = null;
                }
            }
            items[i] = null;
            if (!data) continue;
            const base = 'idb/data/' + String(index.length).padStart(8, '0');
            if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
                data = new Blob([data], { type: 'application/octet-stream' });
            }
            if (data instanceof Blob) {
                const path = base + '.bin';
                beginEntry(path);
                await writeBlob(data);
                endEntry();
                index.push({ id: key, path, kind: 'blob', mime: data.type || 'application/octet-stream', size: data.size });
            } else {
                const isText = typeof data === 'string';
                const path = base + (isText ? '.txt' : '.json');
                beginEntry(path);
                writeText(isText ? data : JSON.stringify(data));
                endEntry();
                index.push({ id: key, path, kind: isText ? 'string' : 'json' });
            }
            if (i % 10 === 0) postMessage({ progress: (i + 1) / items.length });
        }
        database.close();
        beginEntry('idb/index.json');
        writeText(JSON.stringify(index));
        endEntry();
        return { count: index.length, unreadable };
    },
    // 逐条核对 CRC-32。items: [{ data, checksum }]
    async verify({ items }) {
        const total = items.reduce((sum, { data }) => sum + data.size, 0) || 1;
        let done = 0;
        for (const { data, checksum } of items) {
            let crc = -1;
            for (let at = 0; at < data.size; at += CHUNK_BYTES) {
                const bytes = await readBytes(data, at, at + CHUNK_BYTES);
                crc = updateCrc(crc, bytes);
                done += bytes.length;
                release(bytes);
                postMessage({ progress: done / total });
            }
            if (((crc ^ -1) >>> 0) !== checksum) throw new Error('ZIP_ENTRY_CORRUPT');
        }
    },
    compactJson({ data }) {
        return compactJson(data, `@@${crypto.getRandomValues(new Uint32Array(4)).join('-')}:`);
    },
    // items: [{ key, kind, mime, data }]，data 是备份文件的切片。返回写入的条数
    async restore({ items }) {
        const total = items.reduce((sum, { data }) => sum + data.size, 0) || 1;
        let done = 0, count = 0;
        database = await openDatabase();
        for (const { key, kind, mime, data } of items) {
            let record;
            if (kind === 'legacy') record = JSON.parse(await data.text());
            else if (kind === 'blob') {
                // 必须先读出内容：Safari 在线程里把文件切片存进 IndexedDB 时会忽略切片长度
                const bytes = await readBytes(data, 0, data.size);
                record = { id: key, data: new Blob([bytes], { type: mime || 'application/octet-stream' }) };
                release(bytes);
            }
            else {
                const text = await data.text();
                record = { id: key, data: kind === 'json' ? JSON.parse(text) : text };
            }
            if (record && record.id !== undefined) {
                await writeRecord({ id: record.id, data: record.data });
                count++;
            }
            done += data.size;
            postMessage({ progress: done / total });
        }
        database.close();
        return count;
    },
    async finish() {
        if (entries.length > 0xffff) throw new Error('ZIP_TOO_LARGE');
        const directoryStart = offset;
        for (const entry of entries) {
            const header = zipHeader(0x02014b50, [[2, 20], ...commonFields(entry),
                [2, 0], [2, 0], [2, 0], [4, 0], [4, entry.offset]], entry.name);
            sink.append(header);
            offset += header.length;
        }
        sink.append(zipHeader(0x06054b50, [[2, 0], [2, 0], [2, entries.length], [2, entries.length],
            [4, offset - directoryStart], [4, directoryStart], [2, 0]], new Uint8Array(0)));
        const blob = await sink.close();
        sink = null;
        return { count: entries.length, blob };
    }
};

onmessage = async ({ data: { id, operation, args } }) => {
    try {
        postMessage({ id, result: await operations[operation](args || {}) });
    } catch (error) {
        postMessage({ id, error: { name: error.name, message: error.message } });
    }
};
