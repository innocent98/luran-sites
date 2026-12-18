import {
  Award, Check, Clock, CreditCard, Gift, Heart, Leaf, Mail, MapPin, MessageCircle, Phone, RefreshCw,
  Scissors, Shield, Shirt, Sparkles, Star, Truck, Users, Utensils, type LucideIcon,
} from "lucide-react";
import type { z } from "zod";
import type { IconName } from "@/spec";

type Name = z.infer<typeof IconName>;

const MAP: Record<Name, LucideIcon> = {
  truck: Truck, shield: Shield, star: Star, heart: Heart, clock: Clock, "map-pin": MapPin, phone: Phone,
  mail: Mail, gift: Gift, sparkles: Sparkles, leaf: Leaf, scissors: Scissors, utensils: Utensils,
  shirt: Shirt, "credit-card": CreditCard, "message-circle": MessageCircle, check: Check, users: Users,
  award: Award, refresh: RefreshCw,
};

export function Icon({ name, size = 22, strokeWidth = 1.6 }: { name: Name; size?: number; strokeWidth?: number }) {
  const C = MAP[name] ?? Sparkles;
  return <C size={size} strokeWidth={strokeWidth} aria-hidden="true" focusable="false" />;
}
