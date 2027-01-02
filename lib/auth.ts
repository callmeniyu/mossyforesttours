import NextAuth from "next-auth"
import CredentialsProvider from "next-auth/providers/credentials"
import GoogleProvider from "next-auth/providers/google"
import User from "@/models/User"
import dbConnect from "@/lib/dbConnect"
import bcrypt from "bcryptjs"

function normalizeEmail(email?: string | null): string {
    return String(email || "").trim().toLowerCase()
}

async function findUserByEmailInsensitive(email?: string | null) {
    const normalized = normalizeEmail(email)
    if (!normalized) return null
    const exact = await User.findOne({ email: normalized })
    if (exact) return exact
    const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    return User.findOne({ email: { $regex: new RegExp(`^${escaped}$`, "i") } })
}

export const authOptions = {
    providers: [
        CredentialsProvider({
            name: "credentials",
            credentials: {
                email: { label: "Email", type: "email" },
                password: { label: "Password", type: "password" },
            },
            async authorize(credentials) {
                try {
                    await Promise.race([
                        dbConnect(),
                        new Promise((_, reject) =>
                            setTimeout(() => reject(new Error("Database connection timeout")), 5000)
                        ),
                    ])

                    const email = normalizeEmail(credentials?.email)
                    const password = credentials?.password || ""

                    if (!email || !password) {
                        throw new Error("Please enter both email and password.")
                    }

                    const user = await findUserByEmailInsensitive(email)

                    if (!user) {
                        throw new Error("No account found with this email. Please sign up first.")
                    }

                    const hasPasswordHash =
                        typeof user.passwordHash === "string" && user.passwordHash.trim().length > 0

                    // Differentiate Google-created accounts trying to log in with Email & Password
                    if (user.provider === "google" || (!hasPasswordHash && Boolean(user.googleId))) {
                        throw new Error(
                            "This account was created with Google Sign-In. Please click 'Continue with Google' to log in."
                        )
                    }

                    // Guest checkout account without password or Google link yet
                    if (!hasPasswordHash) {
                        throw new Error(
                            "No password is set for this email yet. Please Sign Up with Email & Password or use Continue with Google."
                        )
                    }

                    const isValid = await bcrypt.compare(password, user.passwordHash as string)
                    if (!isValid) {
                        throw new Error("Invalid password. Please check your password and try again.")
                    }

                    return {
                        id: user._id.toString(),
                        email: user.email,
                        name: user.name,
                        image: user.image,
                        provider: "credentials",
                    }
                } catch (error) {
                    console.error("Auth error:", error)
                    throw error
                }
            },
        }),
        GoogleProvider({
            clientId: process.env.GOOGLE_CLIENT_ID as string,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET as string,
        }),
    ],
    callbacks: {
        async signIn(params: {
            user: any
            account: any
            profile?: { email?: string; name?: string; sub?: string; picture?: string }
            email?: { verificationRequest?: boolean }
            credentials?: Record<string, unknown>
        }) {
            const { account, profile } = params

            try {
                await Promise.race([
                    dbConnect(),
                    new Promise((_, reject) =>
                        setTimeout(() => reject(new Error("Database connection timeout")), 5000)
                    ),
                ])

                if (account?.provider === "google") {
                    const normalizedEmail = normalizeEmail(profile?.email || params.user?.email)
                    if (!normalizedEmail) {
                        return "/auth/error?error=missing_email"
                    }

                    const existingUser = await findUserByEmailInsensitive(normalizedEmail)

                    if (!existingUser) {
                        try {
                            await User.create({
                                name: profile?.name || params.user?.name || normalizedEmail.split("@")[0],
                                email: normalizedEmail,
                                passwordHash: "",
                                image: profile?.picture || params.user?.image || "",
                                location: "",
                                bio: "",
                                address: {
                                    whatsapp: "",
                                    phone: "",
                                    pickupAddresses: [],
                                },
                                bookings: [],
                                provider: "google",
                                googleId: profile?.sub || account?.providerAccountId || "",
                            })
                        } catch (err: any) {
                            // Race condition safe check if duplicate key was inserted concurrently
                            if (err?.code === 11000) {
                                const raceUser = await findUserByEmailInsensitive(normalizedEmail)
                                if (raceUser && (raceUser.provider === "google" || raceUser.googleId)) {
                                    return true
                                }
                                return "/auth/error?error=email-already-in-use"
                            }
                            console.error("Failed to create user on Google sign-in:", err)
                            return "/auth/error?error=server_error"
                        }
                    } else {
                        const hasPasswordHash =
                            typeof existingUser.passwordHash === "string" &&
                            existingUser.passwordHash.trim().length > 0

                        const isGuestOnly =
                            !hasPasswordHash &&
                            (!existingUser.provider || existingUser.provider === "guest") &&
                            !existingUser.googleId

                        if (isGuestOnly) {
                            // Upgrade guest booking user safely to Google auth
                            await User.updateOne(
                                { _id: existingUser._id },
                                {
                                    $set: {
                                        provider: "google",
                                        googleId: profile?.sub || account?.providerAccountId || "",
                                        ...(!existingUser.image && (profile?.picture || params.user?.image)
                                            ? { image: profile?.picture || params.user?.image }
                                            : {}),
                                    },
                                }
                            )
                            return true
                        }

                        if (existingUser.provider === "google") {
                            // Backfill googleId / avatar safely if missing
                            const updates: Record<string, any> = {}
                            if (!existingUser.googleId && (profile?.sub || account?.providerAccountId)) {
                                updates.googleId = profile?.sub || account?.providerAccountId
                            }
                            if (!existingUser.image && (profile?.picture || params.user?.image)) {
                                updates.image = profile?.picture || params.user?.image
                            }
                            if (Object.keys(updates).length > 0) {
                                await User.updateOne({ _id: existingUser._id }, { $set: updates })
                            }
                            return true
                        }

                        // Existing Email+Password user trying Google Sign-In
                        if (existingUser.provider === "credentials" || hasPasswordHash) {
                            return "/auth/error?error=email-already-in-use"
                        }

                        return "/auth/error?error=email-already-in-use"
                    }
                }

                return true
            } catch (error) {
                console.error("SignIn callback error:", error)
                return "/auth/error?error=callback_error"
            }
        },
        async jwt({ token, user, account }: { token: Record<string, any>; user?: Record<string, any>; account?: any }) {
            if (user) {
                token.id = user.id
                if (user.email) {
                    token.email = normalizeEmail(user.email)
                }
            }
            if (account?.provider) {
                token.provider = account.provider
                if (account.provider === "google" && token.email) {
                    try {
                        await dbConnect()
                        const dbUser = await findUserByEmailInsensitive(token.email)
                        if (dbUser?._id) {
                            token.id = dbUser._id.toString()
                        }
                    } catch {
                        // Keep token as-is if lookup temporarily fails
                    }
                }
            }
            return token
        },
        async session({ session, token }: { session: any; token: any }) {
            if (session.user) {
                session.user.id = token.id as string
                session.user.provider = token.provider
            }
            return session
        },
    },
    pages: {
        signIn: "/auth",
        error: "/auth/error",
    },
    debug: process.env.NODE_ENV === "development",
    logger: {
        error(code: string, ...metadata: any[]) {
            console.error("[next-auth][error]", code, ...metadata)
        },
        warn(code: string) {
            if (process.env.NODE_ENV === "development") {
                console.warn("[next-auth][warn]", code)
            }
        },
        debug(code: string, ...metadata: any[]) {
            if (process.env.NODE_ENV === "development") {
                console.debug("[next-auth][debug]", code, ...metadata)
            }
        },
    },
    events: {
        async signIn(message: any) {
            try {
                console.log("[next-auth][event][signIn]", {
                    provider: message?.account?.provider || message?.provider,
                    user: message?.user?.email,
                })
            } catch (e) {
                console.log("[next-auth][event][signIn] (error logging)", e)
            }
        },
        async error(message: any) {
            try {
                console.error("[next-auth][event][error]", message)
            } catch (e) {
                console.error("[next-auth][event][error] (error logging)", e)
            }
        },
    },
    secret: process.env.NEXTAUTH_SECRET,
}

const handler = NextAuth(authOptions as any)

export { handler as GET, handler as POST }
