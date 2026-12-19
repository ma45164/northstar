import { createSocket, type Socket } from "node:dgram";
import { networkInterfaces } from "node:os";

export const NETWORK_DISCOVERY_PORT = 4874;
const DISCOVERY_PROTOCOL = "northstar-pos";
const DISCOVERY_VERSION = 1;
const DISCOVERY_TIMEOUT_MS = 1800;

type DiscoveredLanServer = {
  address: string;
  port: number;
};

function isPrivateIPv4(address: string): boolean {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return false;
  }
  return octets[0] === 10 ||
    (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
    (octets[0] === 192 && octets[1] === 168);
}

function isDiscoveryRequest(message: Buffer): boolean {
  if (message.length > 512) return false;
  try {
    const request: unknown = JSON.parse(message.toString("utf8"));
    return typeof request === "object" &&
      request !== null &&
      "protocol" in request &&
      request.protocol === DISCOVERY_PROTOCOL &&
      "action" in request &&
      request.action === "discover" &&
      "version" in request &&
      request.version === DISCOVERY_VERSION;
  } catch {
    return false;
  }
}

function closeSocket(socket: Socket): Promise<void> {
  return new Promise((resolve) => {
    try {
      socket.close(() => resolve());
    } catch {
      resolve();
    }
  });
}

export async function startLanDiscoveryResponders(
  addresses: string[],
  serverPort: number,
): Promise<Socket[]> {
  const sockets: Socket[] = [];
  try {
    for (const address of addresses) {
      const socket = createSocket("udp4");
      socket.on("message", (message, remote) => {
        if (!isDiscoveryRequest(message) || !isPrivateIPv4(remote.address)) return;
        const response = Buffer.from(JSON.stringify({
          protocol: DISCOVERY_PROTOCOL,
          action: "server",
          version: DISCOVERY_VERSION,
          port: serverPort,
        }));
        socket.send(response, remote.port, remote.address, (error) => {
          if (error) console.error("Could not reply to a LAN server discovery request.", error);
        });
      });

      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => {
          socket.removeListener("listening", onListening);
          reject(error);
        };
        const onListening = () => {
          socket.removeListener("error", onError);
          resolve();
        };
        socket.once("error", onError);
        socket.once("listening", onListening);
        socket.bind(NETWORK_DISCOVERY_PORT, address);
      }).catch(async (error: unknown) => {
        await closeSocket(socket);
        throw error;
      });

      socket.on("error", (error) => {
        console.error("LAN server discovery listener failed.", error);
      });
      sockets.push(socket);
    }
    return sockets;
  } catch (error) {
    await stopLanDiscoveryResponders(sockets);
    throw error;
  }
}

export async function stopLanDiscoveryResponders(sockets: Socket[]): Promise<void> {
  await Promise.all(sockets.map(closeSocket));
}

function getBroadcastAddresses(): string[] {
  const broadcastAddresses = Object.values(networkInterfaces())
    .flatMap((interfaces) => interfaces ?? [])
    .filter((networkInterface) =>
      !networkInterface.internal &&
      networkInterface.family === "IPv4" &&
      networkInterface.netmask &&
      isPrivateIPv4(networkInterface.address),
    )
    .map((networkInterface) => {
      const address = networkInterface.address.split(".").map(Number);
      const mask = networkInterface.netmask.split(".").map(Number);
      return address.map((octet, index) =>
        (octet & mask[index]) | (~mask[index] & 255),
      ).join(".");
    });
  return [...new Set([...broadcastAddresses, "255.255.255.255"])];
}

export function discoverLanServers(
  timeoutMilliseconds = DISCOVERY_TIMEOUT_MS,
): Promise<DiscoveredLanServer[]> {
  return new Promise((resolve, reject) => {
    const socket = createSocket({ type: "udp4", reuseAddr: true });
    const discovered = new Map<string, DiscoveredLanServer>();
    const sendErrors: Error[] = [];
    let finished = false;
    let timeout: ReturnType<typeof setTimeout> | null = null;

    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      if (timeout) clearTimeout(timeout);
      void closeSocket(socket).then(() => {
        if (error) reject(error);
        else if (!discovered.size && sendErrors.length) {
          reject(new Error("Could not send a discovery request on this network."));
        } else {
          resolve([...discovered.values()]);
        }
      });
    };

    socket.on("error", finish);
    socket.on("message", (message, remote) => {
      if (!isPrivateIPv4(remote.address) || message.length > 512) return;
      try {
        const response: unknown = JSON.parse(message.toString("utf8"));
        if (
          typeof response !== "object" ||
          response === null ||
          !("protocol" in response) ||
          response.protocol !== DISCOVERY_PROTOCOL ||
          !("action" in response) ||
          response.action !== "server" ||
          !("version" in response) ||
          response.version !== DISCOVERY_VERSION ||
          !("port" in response) ||
          !Number.isInteger(response.port) ||
          (response.port as number) < 1024 ||
          (response.port as number) > 65535
        ) {
          return;
        }

        const server = { address: remote.address, port: response.port as number };
        discovered.set(`${server.address}:${server.port}`, server);
      } catch {
        return;
      }
    });
    socket.once("listening", () => {
      try {
        socket.setBroadcast(true);
        const request = Buffer.from(JSON.stringify({
          protocol: DISCOVERY_PROTOCOL,
          action: "discover",
          version: DISCOVERY_VERSION,
        }));
        for (const address of getBroadcastAddresses()) {
          socket.send(request, NETWORK_DISCOVERY_PORT, address, (error) => {
            if (error) sendErrors.push(error);
          });
        }
        timeout = setTimeout(() => finish(), timeoutMilliseconds);
      } catch (error) {
        finish(error instanceof Error ? error : new Error("Could not discover POS servers on this network."));
      }
    });
    socket.bind(0, "0.0.0.0");
  });
}
