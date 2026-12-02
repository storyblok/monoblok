import { ClientError } from "../error";

type SignedUpload = { id?: number | string; post_url?: string; fields?: Record<string, unknown> };

/** The two calls that differ between space and shared assets. */
export type AssetUploadEndpoints = {
  sign: (query: { filename: string; id?: number; is_private?: boolean }) => Promise<SignedUpload>;
  finish: (assetId: number) => Promise<unknown>;
};

export const hasDefinedFields = (value: Record<string, unknown> | undefined): boolean =>
  Object.values(value ?? {}).some((v) => v !== undefined);

/** Uploads the file to S3 using the signed fields from step 1. */
export async function uploadToS3(
  signedResponse: { post_url?: string; fields?: Record<string, unknown> },
  file: Blob | ArrayBuffer,
  filename: string,
): Promise<void> {
  if (!signedResponse.post_url || !signedResponse.fields) {
    throw new ClientError("Invalid signed response: missing post_url or fields", {
      status: 0,
      statusText: "Invalid signed response",
      data: signedResponse,
    });
  }
  const formData = new FormData();
  for (const [key, value] of Object.entries(signedResponse.fields)) {
    formData.append(key, value as string);
  }
  const contentType =
    (signedResponse.fields["Content-Type"] as string | undefined) ?? "application/octet-stream";
  const blob = file instanceof Blob ? file : new Blob([file], { type: contentType });
  formData.append("file", new File([blob], filename, { type: contentType }));
  const response = await fetch(signedResponse.post_url, { method: "POST", body: formData });
  if (!response.ok) {
    throw new ClientError(`Failed to upload asset to S3: ${response.statusText}`, {
      status: response.status,
      statusText: response.statusText,
      data: undefined,
    });
  }
}

/** Runs sign → S3 upload → finish and returns the uploaded asset's id. */
export async function runSignedUpload(
  options: AssetUploadEndpoints & {
    query: Parameters<AssetUploadEndpoints["sign"]>[0];
    file: Blob | ArrayBuffer;
    replacingAssetId?: number;
  },
): Promise<number> {
  const { sign, finish, query, file, replacingAssetId } = options;
  // Only a replacement may send `id`: from an untyped caller, it would replace that asset's file.
  const { id: _untypedId, ...uploadQuery } = query;
  const signed = await sign(
    replacingAssetId === undefined ? uploadQuery : { ...uploadQuery, id: replacingAssetId },
  );
  if (!signed.id) {
    throw new Error("Invalid signed response: missing id");
  }
  const assetId = Number(signed.id);
  // Any other id means the API started a new asset, which would leave a duplicate behind.
  if (replacingAssetId !== undefined && assetId !== Number(replacingAssetId)) {
    throw new ClientError(
      `Replacing the file of asset ${replacingAssetId} failed: the API signed asset ${assetId} instead.`,
      { status: 0, statusText: "Unexpected signed asset", data: { id: assetId } },
    );
  }
  await uploadToS3(signed, file, query.filename);
  await finish(assetId);
  return assetId;
}

/**
 * Updates an asset's metadata, then replaces its file in place. A rejected metadata update
 * leaves the file untouched; if the file step fails, the metadata stays updated and
 * retrying is safe.
 */
export async function replaceAssetFile(
  options: AssetUploadEndpoints & {
    assetId: number;
    filename: string;
    file: Blob | ArrayBuffer;
    metadata: { is_private?: boolean | null } | undefined;
    updateMetadata: () => Promise<unknown>;
    getIsPrivate: () => Promise<boolean | null | undefined>;
  },
): Promise<void> {
  const { assetId, filename, file, metadata, updateMetadata, getIsPrivate, sign, finish } = options;
  if (!filename) {
    throw new Error("Replacing an asset's file requires a `short_filename`.");
  }
  if ((file instanceof Blob ? file.size : file.byteLength) === 0) {
    throw new Error("Replacing an asset's file requires a non-empty file.");
  }

  if (hasDefinedFields(metadata)) {
    await updateMetadata();
  }
  // A replacement is uploaded publicly readable unless the sign call says otherwise.
  const isPrivate = metadata?.is_private ?? (await getIsPrivate());
  await runSignedUpload({
    sign,
    finish,
    query: { filename, is_private: isPrivate ?? undefined },
    file,
    replacingAssetId: assetId,
  });
}
