<!-- target: src/content/docs/docs/libraries/js/management-api-client/index.mdx#createmanagementapiclient (replace the `oauthToken` row of the options table) -->

| Option       | Description                                                                                                                                                                 |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `oauthToken` | **Required** unless `personalAccessToken` is provided. OAuth bearer token used for authentication, or a function that returns one. See [token providers](#token-providers). |

<!-- target: src/content/docs/docs/libraries/js/management-api-client/index.mdx#token-providers (new section after the `createManagementApiClient()` options, before "Per-request space override") -->

### Token providers

OAuth access tokens expire. To keep one client working across renewals, pass a function as
`oauthToken`: the client calls it before every request, and it can return the token or a promise of
it.

When the API answers `401` with the message `Unauthorized`, the client calls the function again with
`{ rejectedToken }` and retries the request once if it gets a different token. Other `401`
responses, such as for a space that requires two-factor authentication, fail without calling it.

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

If the function throws or returns no token, the request fails without a retry. With `throwOnError`
it rejects with the function's error; otherwise `result.error.cause` holds it.
