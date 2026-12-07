import type { AppConfig } from "../config/index.js";

export type UserContact = { email: string; name: string };

function stringField(value: unknown, key: string): string {
  if (typeof value !== "object" || value === null) return "";
  const field: unknown = Reflect.get(value, key);
  return typeof field === "string" ? field : "";
}

/** Reads a user's email and name from Keycloak's admin API, as the `stock-mailer` service account. */
export class KeycloakUsers {
  private readonly tokenUrl: string;
  private readonly usersUrl: string;

  constructor(private readonly config: AppConfig) {
    const realm = new URL(config.KEYCLOAK_INTERNAL_URL);
    const realmName = realm.pathname.split("/").pop() ?? "";
    this.tokenUrl = `${realm.origin}/realms/${realmName}/protocol/openid-connect/token`;
    this.usersUrl = `${realm.origin}/admin/realms/${realmName}/users`;
  }

  /** `null` when the user no longer exists. */
  async find(userId: string): Promise<UserContact | null> {
    const response = await fetch(`${this.usersUrl}/${userId}`, {
      headers: { authorization: `Bearer ${await this.token()}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Keycloak user lookup answered ${response.status}`);

    const user: unknown = await response.json();
    return { email: stringField(user, "email"), name: stringField(user, "firstName") };
  }

  private async token(): Promise<string> {
    const response = await fetch(this.tokenUrl, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: this.config.KC_MAILER_CLIENT_ID,
        client_secret: this.config.KC_MAILER_CLIENT_SECRET,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Keycloak token request answered ${response.status}`);

    const token = stringField(await response.json(), "access_token");
    if (!token) throw new Error("Keycloak token response has no access_token");
    return token;
  }
}
