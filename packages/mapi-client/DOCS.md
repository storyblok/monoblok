<!-- target: src/content/docs/docs/libraries/js/management-api-client/index.mdx#clientassets-and-clientassetfolders -->
<!-- Replaces the paragraph that starts with "`client.assets.update()` accepts an optional `file` argument". -->
<!-- Add `Badge` to the page's `@astrojs/starlight/components` import. -->

_Updated in_ <Badge text="0.15.1" variant="note" />

`client.assets.update()` accepts an optional `file` argument: with a `short_filename`, the call
updates the metadata first and then replaces the file. The asset keeps its ID and URL, and the
`short_filename` extension sets the content type. If the metadata update fails, the file stays
unchanged. If the file replacement fails, the metadata stays updated, and you can retry the call.
The new file gets the asset’s privacy setting; pass `body.asset.is_private` to skip the request that
fetches the setting. `client.sharedAssets.update()` works the same way.

<!-- target: src/content/docs/docs/api/management/assets/upload-and-replace-assets.mdx#replace -->
<!-- Replaces the section body below the "Replace" heading. -->

The same steps apply to replacing an asset. In the first step, send the existing asset's numeric ID
in the request body under the **`id`** parameter. For a private asset, also send **`is_private`**
set to `true`, or the new file becomes publicly readable. The second and third steps remain the
same.

Example request body for replace (when calling the
[get-signed-response](/docs/api/management/assets/get-signed-response) endpoint):

```json
{
  "filename": "image.jpg",
  "id": 12345678
}
```

The **`id`** must be the numeric ID of the existing asset
[object](/docs/api/management/assets/the-asset-object) you want to replace.
