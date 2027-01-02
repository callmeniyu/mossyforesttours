import { NextResponse } from "next/server"
import User from "@/models/User"
import dbConnect from "@/lib/dbConnect"
import bcrypt from "bcryptjs"

export async function POST(request: Request) {
    try {
        await dbConnect()
        const { username, email, password } = await request.json()

        const normalizedEmail = String(email || "").trim().toLowerCase()
        const cleanName = String(username || "").trim()

        if (!cleanName || !normalizedEmail || !password || String(password).length < 6) {
            return NextResponse.json(
                { error: "Please provide a valid name, email, and password (minimum 6 characters)." },
                { status: 400 }
            )
        }

        const escaped = normalizedEmail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        const existingUser =
            (await User.findOne({ email: normalizedEmail })) ||
            (await User.findOne({ email: { $regex: new RegExp(`^${escaped}$`, "i") } }))

        if (existingUser) {
            if (existingUser.provider === "google" || existingUser.googleId) {
                return NextResponse.json(
                    {
                        error: "This email was registered using Google Sign-In. Please click 'Continue with Google' to log in.",
                        code: "GOOGLE_ACCOUNT_EXISTS",
                    },
                    { status: 400 }
                )
            }

            const hasPasswordHash =
                typeof existingUser.passwordHash === "string" && existingUser.passwordHash.trim().length > 0

            // Allow guest booking profiles (created silently during booking) to set a password and claim their account
            if (!hasPasswordHash && (!existingUser.provider || existingUser.provider === "guest")) {
                const hashedPassword = await bcrypt.hash(password, 12)
                await User.updateOne(
                    { _id: existingUser._id },
                    {
                        $set: {
                            name: cleanName || existingUser.name,
                            email: normalizedEmail,
                            passwordHash: hashedPassword,
                            provider: "credentials",
                        },
                    }
                )
                return NextResponse.json({ message: "Account setup completed successfully" }, { status: 201 })
            }

            return NextResponse.json(
                {
                    error: "An account with this email & password already exists. Please log in instead.",
                    code: "CREDENTIALS_ACCOUNT_EXISTS",
                },
                { status: 400 }
            )
        }

        const hashedPassword = await bcrypt.hash(password, 12)

        const user = await User.create({
            name: cleanName,
            email: normalizedEmail,
            passwordHash: hashedPassword,
            image: "",
            location: "",
            bio: "",
            address: {
                whatsapp: "",
                phone: "",
                pickupAddresses: [],
            },
            bookings: [],
            provider: "credentials",
        })

        return NextResponse.json({ message: "User created successfully", userId: user._id }, { status: 201 })
    } catch (error: any) {
        return NextResponse.json({ error: error.message || "Error creating user" }, { status: 500 })
    }
}
