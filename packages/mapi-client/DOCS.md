<!-- target: src/content/docs/docs/libraries/js/management-api-client/index.mdx#createmanagementapiclient (replace the `personalAccessToken` and `oauthToken` rows of the options table) -->

| Option                | Description                                                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `personalAccessToken` | **Required** unless `oauthToken` is provided. Personal access token used for authentication, or a function that returns one. See token providers.       |
| `oauthToken`          | **Required** unless `personalAccessToken` is provided. OAuth bearer token used for authentication, or a function that returns one. See token providers. |

<!-- target: src/content/docs/docs/libraries/js/management-api-client/index.mdx#token-providers (new section after the `createManagementApiClient()` options, before "Per-request space override") -->

### Token providers

OAuth access tokens expire after a few minutes. To use a client for longer than one token lives,
pass a function as `oauthToken` or `personalAccessToken`. The client calls the function before every
request, so a renewed token takes effect without creating a new client. The function can return the
token or a promise of it.

```ts
const client = createManagementApiClient({
  oauthToken: () => getAccessToken(),
  spaceId: 12345,
});
```

A token can stop working before it expires, for example when another process renews it. When the API
rejects the token, it answers `401` with the message `Unauthorized`, and the client calls the
function again with `{ rejectedToken }`. If the function returns a different token, the client
retries the request once with it. If it returns the rejected token again, the request fails with the
`401`, and its `ClientError` has `credentialRejected` set. A `401` with another message, such as for
a space that requires two-factor authentication, fails the request without calling the function.

```ts
let currentToken = await getAccessToken();

const client = createManagementApiClient({
  oauthToken: async ({ rejectedToken }) => {
    if (rejectedToken === currentToken) {
      currentToken = await renewAccessToken();
    }
    return currentToken;
  },
  spaceId: 12345,
});
```

If the function throws, the request fails without a retry. With `throwOnError`, it rejects with that
error; otherwise `result.error.cause` holds it.
