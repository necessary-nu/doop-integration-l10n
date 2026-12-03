CREATE TABLE "l10n_deleted" (
	"frame_id" text PRIMARY KEY NOT NULL,
	"canvas_id" text NOT NULL,
	"deleted_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "l10n_deleted_canvas" ON "l10n_deleted" USING btree ("canvas_id");--> statement-breakpoint
CREATE INDEX "l10n_deleted_at" ON "l10n_deleted" USING btree ("deleted_at");