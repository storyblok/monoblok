<!-- target: src/content/docs/docs/libraries/js/management-api-client/index.mdx#clientassets-and-clientassetfolders -->
<!-- Replaces the paragraph that starts with "`client.assets.update()` accepts an optional `file` argument". -->

`client.assets.update()` accepts an optional `file` argument: when provided together with a
`short_filename`, the call updates the metadata first and then replaces the file in place. The asset
keeps its ID and URL, and the extension of `short_filename` sets its content type without renaming
the asset. A rejected metadata update leaves the file untouched. If replacing the file fails, the
metadata stays updated, and repeating the call is safe. The replaced file keeps the asset's privacy:
pass `asset.is_private` to skip the request that looks it up. `client.sharedAssets.update()` behaves
the same way. <Badge text="0.15.1" variant="note" /> _Updated in_

<!-- target: src/content/docs/docs/api/management/assets/upload-and-replace-assets.mdx#replace -->
<!-- Replaces the section body below the "Replace" heading. -->

The same steps apply to replacing an asset. In the first step, send the existing asset's numeric ID
in the request body under the **`id`** parameter, and send the asset's current **`is_private`**
value. Without `is_private`, the replaced file becomes publicly readable, even if the asset is
private. The second and third steps remain the same.

Example request body for replace (when calling the
[get-signed-response](/docs/api/management/assets/get-signed-response) endpoint):

```json
{
  "filename": "image.jpg",
  "id": 12345678,
  "is_private": true
}
```

The **`id`** must be the numeric ID of the existing asset
[object](/docs/api/management/assets/the-asset-object) you want to replace.
