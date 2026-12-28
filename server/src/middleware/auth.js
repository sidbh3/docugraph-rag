/**
 * JWT authentication middleware.
 *
 * Tokens are issued by the auth routes and sent by the client as
 * `Authorization: Bearer <token>`. The verified user id is attached
 * as `req.userId`; every document/chat query is scoped by it, which
 * is what keeps one user's documents invisible to another.
 */
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";

export function signToken(user) {
  return jwt.sign({ sub: user._id.toString(), email: user.email }, env.jwtSecret, {
    expiresIn: env.jwtExpiresIn,
  });
}

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) {
    return res.status(401).json({ error: "Authentication required." });
  }
  try {
    const payload = jwt.verify(token, env.jwtSecret);
    req.userId = payload.sub;
    return next();
  } catch {
    return res.status(401).json({ error: "Invalid or expired token." });
  }
}
