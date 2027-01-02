"use client";

import { Suspense } from "react";
import { useSearchParams, useRouter } from "next/navigation";

function AuthErrorContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const error = searchParams.get("error");

  const getErrorDetails = () => {
    switch (error) {
      case "email-already-in-use":
      case "OAuthAccountNotLinked":
        return {
          title: "Use Email & Password to Log In",
          message:
            "An account with this email was created using Email & Password. Please return to the login page and sign in with your password instead of Google.",
        };
      case "access_denied":
        return {
          title: "Google Sign-In Cancelled",
          message:
            "You cancelled or denied access to your Google account. You can try again or log in with email and password.",
        };
      case "missing_email":
        return {
          title: "Email Permission Required",
          message:
            "Google did not share your email address. Please ensure email access is permitted or sign up using Email & Password.",
        };
      case "server_error":
      case "callback_error":
      case "OAuthCallback":
      case "OAuthSignin":
        return {
          title: "Sign-In Temporarily Unavailable",
          message:
            "We encountered a problem connecting to the authentication service. Please try again in a moment.",
        };
      default:
        return {
          title: "Authentication Error",
          message: error
            ? `Unable to sign in (${error}). Please try again or use your original sign-in method.`
            : "An unexpected error occurred during sign-in. Please try again.",
        };
    }
  };

  const details = getErrorDetails();

  return (
    <div className="min-h-[70vh] flex items-center justify-center px-4 py-16 bg-gray-50 font-poppins">
      <div className="max-w-md w-full bg-white rounded-2xl shadow-lg border border-red-100 p-8 text-center">
        <div className="w-12 h-12 rounded-full bg-red-50 text-red-600 flex items-center justify-center mx-auto mb-4 text-xl font-bold">
          !
        </div>
        <h1 className="text-xl font-bold text-gray-900 mb-3">{details.title}</h1>
        <p className="text-sm text-gray-600 leading-relaxed mb-6">{details.message}</p>
        <button
          onClick={() => router.push("/auth")}
          className="w-full bg-primary_green text-white font-semibold py-3 rounded-lg hover:opacity-95 transition"
        >
          Back to Login
        </button>
      </div>
    </div>
  );
}

export default function AuthErrorPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-[70vh] flex items-center justify-center px-4 py-16 bg-gray-50 text-sm text-gray-500">
          Loading...
        </div>
      }
    >
      <AuthErrorContent />
    </Suspense>
  );
}
