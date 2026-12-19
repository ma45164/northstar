import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  isSameOriginMutation,
} from "@/lib/auth";
import { commitStoreData, isRecord, parseStoreData } from "@/lib/store-data";

export const runtime = "nodejs";
const MAX_SYNC_BODY_BYTES = 16_000_000;

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }

  let user;
  try {
    user = await getAuthenticatedUser();
  } catch (error) {
    console.error("Could not verify access for store data sync.", error);
    return NextResponse.json({ error: "Store data sync is unavailable." }, { status: 503 });
  }
  if (!user) {
    return NextResponse.json({ error: "Sign in to sync store data." }, { status: 401 });
  }

  let body: unknown;
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_SYNC_BODY_BYTES) {
      return NextResponse.json({ error: "Store data exceeds the sync size limit." }, { status: 413 });
    }
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Invalid store data." }, { status: 400 });
  }

  if (
    !isRecord(body) ||
    typeof body.storeId !== "string" ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(body.storeId) ||
    !Number.isSafeInteger(body.expectedVersion) ||
    (body.expectedVersion as number) < 0 ||
    typeof body.requestId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.requestId)
  ) {
    return NextResponse.json({ error: "Invalid store sync details." }, { status: 400 });
  }

  const data = parseStoreData(body.data);
  if (!data) {
    return NextResponse.json({ error: "Store data has an invalid format or contains unsupported records." }, { status: 400 });
  }

  try {
    const result = await commitStoreData({
      user,
      storeId: body.storeId,
      expectedVersion: body.expectedVersion as number,
      requestId: body.requestId,
      data,
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({
      success: true,
      version: result.version,
      changed: result.changed,
      replayed: result.replayed,
    });
  } catch (error) {
    console.error("Store data sync failed.", error);
    return NextResponse.json(
      { error: "Store data could not be saved to the database." },
      { status: 503 },
    );
  }
}
