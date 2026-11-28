import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { avatarUploadParams, cloudinaryConfigProblem, isOwnAvatarUrl, readCloudinaryConfig, signParams } from "../src/services/cloudinary.js";

const config = { cloudName: "demo", apiKey: "123", apiSecret: "shh" };

test("reads CLOUDINARY_URL or the three separate variables, and nothing partial", () => {
  assert.deepEqual(readCloudinaryConfig({ CLOUDINARY_URL: "cloudinary://123:shh@demo" }), config);
  assert.deepEqual(
    readCloudinaryConfig({ CLOUDINARY_CLOUD_NAME: "demo", CLOUDINARY_API_KEY: "123", CLOUDINARY_API_SECRET: "shh" }),
    config,
  );
  assert.equal(readCloudinaryConfig({ CLOUDINARY_CLOUD_NAME: "demo", CLOUDINARY_API_KEY: "123" }), null);
});

test("accepts the value exactly as Cloudinary's dashboard shows it, and rejects placeholders", () => {
  assert.deepEqual(readCloudinaryConfig({ CLOUDINARY_URL: "CLOUDINARY_URL=cloudinary://123:shh@demo" }), config);
  assert.deepEqual(readCloudinaryConfig({ CLOUDINARY_URL: ' "cloudinary://123:shh@demo" ' }), config);
  assert.equal(readCloudinaryConfig({ CLOUDINARY_URL: "cloudinary://<your_api_key>:<your_api_secret>@demo" }), null);
  assert.equal(readCloudinaryConfig({ CLOUDINARY_URL: "cloudinary://123:**********@demo" }), null);
});

test("config problems are explained without leaking the secret", () => {
  const bad = cloudinaryConfigProblem({ CLOUDINARY_URL: "cloudinary://123:topsecret" });
  assert.match(bad, /not in the form/);
  assert.ok(!bad.includes("topsecret"));
  assert.match(cloudinaryConfigProblem({}), /not set/);
  assert.match(cloudinaryConfigProblem({ CLOUDINARY_CLOUD_NAME: "demo" }), /Missing CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET/);
});

test("signature follows Cloudinary's sorted key=value&... + secret SHA-1 rule", () => {
  const expected = createHash("sha1").update("a=1&b=two" + "shh").digest("hex");
  assert.equal(signParams({ b: "two", a: 1 }, "shh"), expected);
});

test("upload params pin the folder and per-user public id and never expose the secret", () => {
  const upload = avatarUploadParams(config, 42, 1_700_000_000_000);

  // Path lives in the public ID so it survives Cloudinary's dynamic folder mode.
  assert.equal(upload.params.public_id, "watchwise/avatars/user_42");
  assert.ok(!("folder" in upload.params));
  assert.equal(upload.params.timestamp, 1_700_000_000);
  assert.equal(upload.signature, signParams(upload.params, "shh"));
  assert.ok(!JSON.stringify(upload).includes("shh"));
});

test("only this user's avatar in this cloud is accepted as a profile picture", () => {
  const own = "https://res.cloudinary.com/demo/image/upload/v1/watchwise/avatars/user_42.webp";
  assert.equal(isOwnAvatarUrl(own, config, 42), true);
  assert.equal(isOwnAvatarUrl(own, config, 7), false, "someone else's avatar");
  assert.equal(isOwnAvatarUrl(own.replace("/demo/", "/other/"), config, 42), false, "another cloud");
  assert.equal(isOwnAvatarUrl("https://evil.example/watchwise/avatars/user_42.webp", config, 42), false);
  assert.equal(isOwnAvatarUrl("not a url", config, 42), false);
});
