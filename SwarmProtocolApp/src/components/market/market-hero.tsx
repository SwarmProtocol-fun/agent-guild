"use client";

import { Star, Download, Search } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/page-header";
import { Input } from "@/components/ui/input";
import type { AgentPackage, CommunityMarketItem } from "@/lib/market/types";

interface MarketHeroProps {
    featuredAgents: AgentPackage[];
    featuredCommunity: CommunityMarketItem[];
    inventoryCount: number;
    search: string;
    onSearchChange: (value: string) => void;
    onSelectPersona: (persona: AgentPackage) => void;
}

export function MarketHero({
    featuredAgents, featuredCommunity, inventoryCount,
    search, onSearchChange, onSelectPersona,
}: MarketHeroProps) {
    const hasFeatured = featuredAgents.length > 0 || featuredCommunity.length > 0;

    return (
        <div className="mb-8">
                <PageHeader title="Marketplace" description="Discover agents, mods, plugins, and skills for Swarm Protocol">
                    <Badge variant="outline">{inventoryCount} owned</Badge>
                </PageHeader>

                {/* Global search */}
                <div className="relative max-w-2xl mb-6">
                    <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                        placeholder="Search all agents, mods, plugins, skills..."
                        value={search}
                        onChange={(e) => onSearchChange(e.target.value)}
                        className="pl-11 h-10"
                    />
                </div>

                {/* Featured carousel */}
                {hasFeatured && (
                    <div>
                        <div className="flex items-center gap-2 mb-3">
                            <h2 className="text-sm font-semibold">Featured and trending</h2>
                        </div>
                        <div className="flex gap-3 overflow-x-auto pb-2 scrollbar-none">
                            {featuredAgents.map((agent) => (
                                <Card
                                    key={`feat-agent-${agent.id}`}
                                    className="min-w-[300px] max-w-[340px] p-4 cursor-pointer hover:border-foreground/20 transition-colors shrink-0"
                                    onClick={() => onSelectPersona(agent)}
                                >
                                    <div className="flex items-center gap-3 mb-3">
                                        <span className="text-3xl">{agent.icon}</span>
                                        <div className="min-w-0 flex-1">
                                            <h3 className="font-bold text-sm truncate">{agent.name}</h3>
                                            <p className="text-xs text-muted-foreground">Agent</p>
                                        </div>
                                        {agent.pricing.configPurchase ? (
                                            <Badge className="text-[10px] bg-amber-500/20 text-amber-400 border-amber-500/30 shrink-0">
                                                ${agent.pricing.configPurchase}
                                            </Badge>
                                        ) : (
                                            <Badge className="text-[10px] bg-emerald-500/20 text-emerald-400 border-emerald-500/30 shrink-0">
                                                Free
                                            </Badge>
                                        )}
                                    </div>
                                    <p className="text-xs text-muted-foreground line-clamp-2 mb-3">{agent.description}</p>
                                    <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                                        <span className="flex items-center gap-0.5">
                                            <Download className="h-2.5 w-2.5" /> {agent.installCount ?? 0} installs
                                        </span>
                                        {(agent.avgRating ?? 0) > 0 && (
                                            <span className="flex items-center gap-0.5">
                                                <Star className="h-2.5 w-2.5 text-yellow-500 fill-yellow-500" />
                                                {agent.avgRating.toFixed(1)} ({agent.ratingCount})
                                            </span>
                                        )}
                                    </div>
                                </Card>
                            ))}
                            {featuredCommunity.map((item) => (
                                <Card
                                    key={`feat-community-${item.id}`}
                                    className="min-w-[300px] max-w-[340px] p-4 hover:border-foreground/20 transition-colors shrink-0"
                                >
                                    <div className="flex items-center gap-3 mb-3">
                                        <span className="text-3xl">{item.icon}</span>
                                        <div className="min-w-0 flex-1">
                                            <h3 className="font-bold text-sm text-foreground truncate">{item.name}</h3>
                                            <p className="text-xs text-muted-foreground capitalize">{item.type}</p>
                                        </div>
                                    </div>
                                    <p className="text-xs text-muted-foreground line-clamp-2 mb-3">{item.description}</p>
                                    <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                                        <span className="flex items-center gap-0.5">
                                            <Download className="h-2.5 w-2.5" /> {item.installCount ?? 0}
                                        </span>
                                        {(item.avgRating ?? 0) > 0 && (
                                            <span className="flex items-center gap-0.5">
                                                <Star className="h-2.5 w-2.5 text-yellow-500 fill-yellow-500" />
                                                {item.avgRating!.toFixed(1)} ({item.ratingCount ?? 0})
                                            </span>
                                        )}
                                    </div>
                                </Card>
                            ))}
                        </div>
                    </div>
                )}
        </div>
    );
}
