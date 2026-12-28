/**
 * Auth routes: register, login, current user.
 * Input is validated with zod; login failures deliberately return
 * one generic message so accounts cannot be enumerated.
 */
import { Router } from "express";
import { z } from "zod";
import { User } from "../models/User.js";
import { requireAuth, signToken } from "../middleware/auth.js";
import { asyncHandler, httpError } from "../middleware/error.js";

const credentialsSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8).max(128),
});

function parseCredentials(body, { requireName }) {
  const parsed = credentialsSchema.safeParse(body);
  if (!parsed.success || (requireName && !parsed.data.name)) {
    throw httpError(
      400,
      requireName
        ? "Name, a valid email and a password of 8+ characters are required."
        : "A valid email and password are required.",
    );
  }
  return parsed.data;
}

export const authRouter = Router();

authRouter.post(
  "/register",
  asyncHandler(async (req, res) => {
    const { name, email, password } = parseCredentials(req.body, { requireName: true });
    if (await User.exists({ email })) {
      throw httpError(409, "An account with this email already exists.");
    }
    const user = new User({ name, email });
    await user.setPassword(password);
    await user.save();
    res.status(201).json({ token: signToken(user), user: user.toPublicJSON() });
  }),
);

authRouter.post(
  "/login",
  asyncHandler(async (req, res) => {
    const { email, password } = parseCredentials(req.body, { requireName: false });
    const user = await User.findOne({ email }).select("+passwordHash");
    if (!user || !(await user.verifyPassword(password))) {
      throw httpError(401, "Invalid email or password.");
    }
    res.json({ token: signToken(user), user: user.toPublicJSON() });
  }),
);

authRouter.get(
  "/me",
  requireAuth,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.userId);
    if (!user) throw httpError(401, "Account no longer exists.");
    res.json({ user: user.toPublicJSON() });
  }),
);
