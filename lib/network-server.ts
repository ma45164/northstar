import { request as createHttpRequest } from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { generate as generateCertificate } from "selfsigned";
import {
  startLanDiscoveryResponders,
  stopLanDiscoveryResponders,
} from "./network-discovery";
import { getNetworkProxyToken } from "./network-proxy-auth";

const DEFAULT_PORT = 4875;
const DEFAULT_UPSTREAM_PORT = 3000;
const NETWORK_SERVER_STATE_KEY = "__northstarNetworkServerState";
const LAN_ROOT_CA_NAME = "Northstar POS LAN Root CA";

type NetworkServerState = {
  servers: HttpsServer[];
  addresses: string[];
  bindAddress: string | null;
  discoverySockets: import("node:dgram").Socket[];
  discoveryError: string | null;
  discoveryStarting: Promise<void> | null;
  connections: Set<import("node:stream").Duplex>;
  port: number;
  upstreamPort: number;
  starting: Promise<void> | null;
  stopping: Promise<void> | null;
};

type NetworkServerGlobal = typeof globalThis & {
  [NETWORK_SERVER_STATE_KEY]?: NetworkServerState;
};

type RootCertificate = {
  certificate: string;
  privateKey: string;
};

const serverGlobal = globalThis as NetworkServerGlobal;
const serverState = serverGlobal[NETWORK_SERVER_STATE_KEY] ??= {
  servers: [],
  addresses: [],
  bindAddress: null,
  discoverySockets: [],
  discoveryError: null,
  discoveryStarting: null,
  connections: new Set(),
  port: DEFAULT_PORT,
  upstreamPort: DEFAULT_UPSTREAM_PORT,
  starting: null,
  stopping: null,
};
serverState.discoverySockets ??= [];
serverState.discoveryError ??= null;
serverState.discoveryStarting ??= null;

function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === code;
}

function isPrivateIPv4(address: string): boolean {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return false;
  }
  return octets[0] === 10 ||
    (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
    (octets[0] === 192 && octets[1] === 168);
}

export type LanNetworkInterface = {
  name: string;
  address: string;
};

export function getLanNetworkInterfaces(): LanNetworkInterface[] {
  return Object.entries(networkInterfaces())
    .flatMap(([name, interfaces]) => (interfaces ?? [])
    .filter((address) =>
      !address.internal &&
      address.family === "IPv4" &&
      isPrivateIPv4(address.address),
    )
      .map((address) => ({ name, address: address.address })))
    .sort((left, right) =>
      left.name.localeCompare(right.name) || left.address.localeCompare(right.address),
    );
}

export function getLanIPv4Addresses(): string[] {
  return [...new Set(getLanNetworkInterfaces().map((networkInterface) => networkInterface.address))].sort();
}

async function ensureLanDiscoveryResponders(): Promise<void> {
  if (
    serverState.discoverySockets.length ||
    serverState.discoveryStarting ||
    !serverState.servers.some((server) => server.listening)
  ) {
    if (serverState.discoveryStarting) await serverState.discoveryStarting;
    return;
  }

  const startTask = (async () => {
    try {
      serverState.discoverySockets = await startLanDiscoveryResponders(
        serverState.addresses,
        serverState.port,
      );
      serverState.discoveryError = null;
    } catch (error) {
      serverState.discoverySockets = [];
      serverState.discoveryError = error instanceof Error
        ? error.message
        : "LAN server auto-discovery is unavailable.";
      console.error("Could not start LAN server auto-discovery.", error);
    }
  })();
  serverState.discoveryStarting = startTask;
  try {
    await startTask;
  } finally {
    if (serverState.discoveryStarting === startTask) serverState.discoveryStarting = null;
  }
}

function getCertificateDirectory(): string {
  const dataDirectory = process.env.LOCALAPPDATA ??
    process.env.XDG_DATA_HOME ??
    join(process.env.HOME ?? process.cwd(), ".local", "share");
  return join(dataDirectory, "Northstar POS", "lan-server");
}

async function loadOrCreateRootCertificate(): Promise<RootCertificate> {
  const directory = getCertificateDirectory();
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const certificatePath = join(directory, "lan-root-ca.crt");
  const privateKeyPath = join(directory, "lan-root-ca.key");
  const [certificate, privateKey] = await Promise.all([
    readFile(certificatePath, "utf8").catch((error: unknown) => {
    if (hasErrorCode(error, "ENOENT")) return null;
    throw error;
    }),
    readFile(privateKeyPath, "utf8").catch((error: unknown) => {
    if (hasErrorCode(error, "ENOENT")) return null;
    throw error;
    }),
  ]);
  if (certificate !== null || privateKey !== null) {
    if (certificate === null || privateKey === null) {
    throw new Error("The saved LAN certificate is incomplete. Keep its certificate and private key together.");
    }
    try {
    new X509Certificate(certificate);
    createPrivateKey(privateKey);
    return { certificate, privateKey };
    } catch {
      throw new Error("The saved LAN certificate could not be read. Keep its certificate and private key together.");
    }
  }

  const notBeforeDate = new Date(Date.now() - 60_000);
  const notAfterDate = new Date(notBeforeDate);
  notAfterDate.setFullYear(notAfterDate.getFullYear() + 5);
  const root = await generateCertificate(
    [{ name: "commonName", value: LAN_ROOT_CA_NAME }],
    {
      algorithm: "sha256",
      keySize: 2048,
      notBeforeDate,
      notAfterDate,
      extensions: [
        { name: "basicConstraints", cA: true, pathLenConstraint: 0, critical: true },
        { name: "keyUsage", keyCertSign: true, cRLSign: true, critical: true },
      ],
    },
  );
  const temporarySuffix = `${process.pid}-${Date.now()}`;
  const temporaryCertificatePath = `${certificatePath}.${temporarySuffix}.tmp`;
  const temporaryPrivateKeyPath = `${privateKeyPath}.${temporarySuffix}.tmp`;
  try {
    await writeFile(temporaryPrivateKeyPath, root.private, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await writeFile(temporaryCertificatePath, root.cert, { encoding: "utf8", mode: 0o644, flag: "wx" });
    await rename(temporaryPrivateKeyPath, privateKeyPath);
    await rename(temporaryCertificatePath, certificatePath);
  } catch (error) {
    try {
      await Promise.all([
        unlink(temporaryPrivateKeyPath).catch((cleanupError: unknown) => {
          if (!hasErrorCode(cleanupError, "ENOENT")) throw cleanupError;
        }),
        unlink(temporaryCertificatePath).catch((cleanupError: unknown) => {
          if (!hasErrorCode(cleanupError, "ENOENT")) throw cleanupError;
        }),
      ]);
    } catch (cleanupError) {
      console.error("Could not clean up temporary LAN certificate files.", cleanupError);
    }
    throw error;
  }
  return { certificate: root.cert, privateKey: root.private };
}

async function createServerCertificate(root: RootCertificate) {
  const altNames = [
    { type: 2 as const, value: "localhost" },
    { type: 7 as const, ip: "127.0.0.1" },
    ...getLanIPv4Addresses().map((ip) => ({ type: 7 as const, ip })),
  ];
  const notBeforeDate = new Date(Date.now() - 60_000);
  const notAfterDate = new Date(notBeforeDate);
  notAfterDate.setFullYear(notAfterDate.getFullYear() + 1);
  const certificate = await generateCertificate(
    [{ name: "commonName", value: "northstar-pos.local" }],
    {
      algorithm: "sha256",
      keySize: 2048,
      notBeforeDate,
      notAfterDate,
      ca: { key: root.privateKey, cert: root.certificate },
      extensions: [
        { name: "basicConstraints", cA: false, critical: true },
        { name: "keyUsage", digitalSignature: true, keyEncipherment: true, critical: true },
        { name: "extKeyUsage", serverAuth: true },
        { name: "subjectAltName", altNames },
      ],
    },
  );
  return { key: certificate.private, cert: certificate.cert };
}

function getClientAddress(address: string | undefined): string {
  return (address ?? "Unknown").replace(/^::ffff:/, "").slice(0, 80);
}

function getForwardedHeaders(
  headers: import("node:http").IncomingHttpHeaders,
  clientAddress: string,
  port: number,
): import("node:http").OutgoingHttpHeaders {
  const publicHost = headers.host ?? `localhost:${port}`;
  return {
    ...headers,
    host: publicHost,
    "x-forwarded-host": publicHost,
    "x-forwarded-proto": "https",
    "x-forwarded-port": String(port),
    "x-forwarded-for": clientAddress,
    "x-northstar-lan-ip": clientAddress,
    "x-northstar-proxy-token": getNetworkProxyToken(),
  };
}

function proxyRequest(
  request: import("node:http").IncomingMessage,
  response: import("node:http").ServerResponse,
  port: number,
  upstreamPort: number,
): void {
  const clientAddress = getClientAddress(request.socket.remoteAddress);
  const upstreamRequest = createHttpRequest({
    hostname: "127.0.0.1",
    port: upstreamPort,
    method: request.method,
    path: request.url,
    headers: getForwardedHeaders(request.headers, clientAddress, port),
  }, (upstreamResponse) => {
    response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
    upstreamResponse.pipe(response);
  });
  upstreamRequest.on("error", (error) => {
    console.error("LAN server could not reach the local POS process.", error);
    if (!response.headersSent) {
      response.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
    }
    response.end(JSON.stringify({ error: "The local POS server is unavailable." }));
  });
  request.pipe(upstreamRequest);
}

function proxyUpgrade(
  request: import("node:http").IncomingMessage,
  socket: import("node:stream").Duplex,
  head: Buffer,
  port: number,
  upstreamPort: number,
): void {
  const clientAddress = getClientAddress(request.socket.remoteAddress);
  const upstreamRequest = createHttpRequest({
    hostname: "127.0.0.1",
    port: upstreamPort,
    method: request.method,
    path: request.url,
    headers: getForwardedHeaders(request.headers, clientAddress, port),
  });
  upstreamRequest.on("upgrade", (upstreamResponse, upstreamSocket, upstreamHead) => {
    const responseLines = [
      `HTTP/${upstreamResponse.httpVersion} ${upstreamResponse.statusCode} ${upstreamResponse.statusMessage ?? ""}`,
    ];
    for (let index = 0; index < upstreamResponse.rawHeaders.length; index += 2) {
      responseLines.push(`${upstreamResponse.rawHeaders[index]}: ${upstreamResponse.rawHeaders[index + 1]}`);
    }
    socket.write(`${responseLines.join("\r\n")}\r\n\r\n`);
    if (head.length) upstreamSocket.write(head);
    if (upstreamHead.length) socket.write(upstreamHead);
    upstreamSocket.pipe(socket);
    socket.pipe(upstreamSocket);
  });
  upstreamRequest.on("response", (upstreamResponse) => {
    socket.end(`HTTP/1.1 ${upstreamResponse.statusCode ?? 502} ${upstreamResponse.statusMessage ?? "Bad Gateway"}\r\nConnection: close\r\n\r\n`);
  });
  upstreamRequest.on("error", (error) => {
    console.error("LAN WebSocket proxy could not reach the local POS process.", error);
    socket.destroy();
  });
  upstreamRequest.end();
}

export async function startLanServer(port: number, bindAddress: string | null = null): Promise<void> {
  if (serverState.servers.some((server) => server.listening)) {
    if (serverState.port === port && serverState.bindAddress === bindAddress) {
      await ensureLanDiscoveryResponders();
      return;
    }
    throw new Error(`The LAN server is already running on port ${serverState.port}. Stop it before changing ports.`);
  }
  if (serverState.starting) {
    await serverState.starting;
    if (serverState.port !== port || serverState.bindAddress !== bindAddress) {
      throw new Error(`The LAN server is already starting on port ${serverState.port}.`);
    }
    return;
  }

  const startTask = (async () => {
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error("The LAN server port must be a whole number between 1 and 65535.");
    }
    const availableAddresses = getLanIPv4Addresses();
    if (bindAddress !== null && !availableAddresses.includes(bindAddress)) {
      throw new Error("The selected network adapter is no longer available. Choose an active adapter and try again.");
    }
    const addresses = bindAddress === null ? availableAddresses : [bindAddress];
    if (!addresses.length) {
      throw new Error("No private IPv4 network address is available. Connect this computer to the store Wi-Fi or LAN.");
    }
    const root = await loadOrCreateRootCertificate();
    const credentials = await createServerCertificate(root);
    const upstreamPort = Number.parseInt(process.env.PORT ?? String(DEFAULT_UPSTREAM_PORT), 10);
    if (!Number.isInteger(upstreamPort) || upstreamPort < 1 || upstreamPort > 65535) {
      throw new Error("The local POS server port is invalid. Set PORT to a valid port before starting.");
    }
    let activePort = port;
    const servers = addresses.map((address) => {
      const server = createHttpsServer(credentials, (request, response) => {
        proxyRequest(request, response, activePort, upstreamPort);
      });
      server.on("connection", (socket) => {
        serverState.connections.add(socket);
        socket.once("close", () => serverState.connections.delete(socket));
      });
      server.on("upgrade", (request, socket, head) => {
        proxyUpgrade(request, socket, head, activePort, upstreamPort);
      });
      return { address, server };
    });
    const startedServers: HttpsServer[] = [];
    try {
      for (const { address, server } of servers) {
        await new Promise<void>((resolve, reject) => {
          const onError = (error: Error) => {
            server.removeListener("listening", onListening);
            reject(error);
          };
          const onListening = () => {
            server.removeListener("error", onError);
            const listeningAddress = server.address();
            if (!listeningAddress || typeof listeningAddress === "string") {
              reject(new Error("The LAN server did not report its listening address."));
              return;
            }
            if (port === 0) activePort = listeningAddress.port;
            resolve();
          };
          server.once("error", onError);
          server.once("listening", onListening);
          server.listen(activePort, address);
        });
        startedServers.push(server);
      }
    } catch (error) {
      await Promise.all(startedServers.map((server) => new Promise<void>((resolve, reject) => {
        server.close((closeError) => {
          if (closeError) reject(closeError);
          else resolve();
        });
        server.closeAllConnections();
      })));
      throw error;
    }
    serverState.servers = startedServers;
    serverState.addresses = addresses;
    serverState.bindAddress = bindAddress;
    serverState.port = activePort;
    serverState.upstreamPort = upstreamPort;
    await ensureLanDiscoveryResponders();
  })();

  serverState.starting = startTask;
  try {
    await startTask;
  } finally {
    if (serverState.starting === startTask) serverState.starting = null;
  }
}

export async function stopLanServer(): Promise<void> {
  if (serverState.stopping) return serverState.stopping;
  if (serverState.discoveryStarting) await serverState.discoveryStarting;
  const servers = serverState.servers.filter((server) => server.listening);
  const discoverySockets = serverState.discoverySockets;
  if (!servers.length && !discoverySockets.length) {
    serverState.servers = [];
    serverState.addresses = [];
    serverState.bindAddress = null;
    serverState.discoveryError = null;
    return;
  }

  const stopTask = Promise.all([
    ...servers.map((server) => new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
      server.closeAllConnections();
    })),
    stopLanDiscoveryResponders(discoverySockets),
  ]).then(() => undefined);
  serverState.stopping = stopTask;
  try {
    for (const connection of serverState.connections) connection.destroy();
    await stopTask;
    serverState.servers = [];
    serverState.addresses = [];
    serverState.bindAddress = null;
    serverState.discoverySockets = [];
    serverState.discoveryError = null;
    serverState.connections.clear();
  } finally {
    serverState.stopping = null;
  }
}

export function scheduleLanServerStop(delayMilliseconds = 700): void {
  const timer = setTimeout(() => {
    void stopLanServer().catch((error) => {
      console.error("Could not stop the LAN server.", error);
    });
  }, delayMilliseconds);
  timer.unref();
}

export async function getLanRootCertificate(): Promise<string> {
  const certificate = await readFile(join(getCertificateDirectory(), "lan-root-ca.crt"), "utf8");
  new X509Certificate(certificate);
  return certificate;
}

export type LanServerStatus = {
  running: boolean;
  port: number;
  upstreamPort: number;
  addresses: string[];
  interfaces: LanNetworkInterface[];
  bindAddress: string | null;
  certificateReady: boolean;
  discoveryAvailable: boolean;
  discoveryError: string | null;
};

export async function getLanServerStatus(): Promise<LanServerStatus> {
  await ensureLanDiscoveryResponders();
  let certificateReady = false;
  try {
    await getLanRootCertificate();
    certificateReady = true;
  } catch (error) {
    if (!hasErrorCode(error, "ENOENT")) throw error;
  }
  return {
    running: serverState.servers.length > 0 && serverState.servers.every((server) => server.listening),
    port: serverState.port,
    upstreamPort: serverState.upstreamPort,
    bindAddress: serverState.bindAddress,
    interfaces: getLanNetworkInterfaces(),
    discoveryAvailable: serverState.discoverySockets.length > 0,
    discoveryError: serverState.discoveryError,
    addresses: serverState.servers.length && serverState.servers.every((server) => server.listening)
      ? serverState.addresses
      : getLanIPv4Addresses(),
    certificateReady,
  };
}
