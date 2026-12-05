import { describe, expect, it } from "vitest";
import { menuAccountLabel } from "@/features/profile/account-label";
import { sanitizeSettings } from "@/application/services/settings-service";

describe("profile name on the product", () => {
  it("shows the name the person saved even when the stored username was cut short", () => {
    const label = menuAccountLabel(
      {
        userId: "u1",
        displayName: "Safety Name",
        username: "someone.longname@gmail.com",
      },
      { displayName: "Sara", username: "someone.longname@gmail.c" },
    );
    expect(label.displayName).toBe("Sara");
  });

  it("does not keep a copied Radiar name on another account", () => {
    const label = menuAccountLabel(
      {
        userId: "u1",
        displayName: "Safety Name",
        username: "sara@example.com",
      },
      { displayName: "Radiar", username: "radiar" },
    );
    expect(label.displayName).toBe("Safety Name");
  });

  it("keeps a full email as the profile username", () => {
    const settings = sanitizeSettings({
      profiles: [
        {
          id: "p1",
          displayName: "Sara",
          username: "someone.longname@gmail.com",
          avatarInitial: "S",
          avatarColor: "#2962ff",
        },
      ],
      activeProfileId: "p1",
    });
    expect(settings.profiles[0]?.username).toBe("someone.longname@gmail.com");
    expect(settings.profiles[0]?.displayName).toBe("Sara");
  });
});
