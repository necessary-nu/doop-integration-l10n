CREATE TABLE "l10n_languages" (
	"canvas_id" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"targets" jsonb NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "l10n_shown" (
	"canvas_id" text NOT NULL,
	"frame_id" text NOT NULL,
	"element_id" text DEFAULT '' NOT NULL,
	"language" text NOT NULL,
	CONSTRAINT "l10n_shown_frame_id_element_id_pk" PRIMARY KEY("frame_id","element_id")
);
--> statement-breakpoint
CREATE TABLE "l10n_strings" (
	"canvas_id" text NOT NULL,
	"frame_id" text NOT NULL,
	"element_id" text NOT NULL,
	"language" text NOT NULL,
	"html" text NOT NULL,
	"html_hash" text NOT NULL,
	"source_hash" text NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "l10n_strings_frame_id_element_id_language_pk" PRIMARY KEY("frame_id","element_id","language")
);
--> statement-breakpoint
CREATE TABLE "l10n_units" (
	"canvas_id" text NOT NULL,
	"frame_id" text NOT NULL,
	"element_id" text NOT NULL,
	"source_html" text NOT NULL,
	"source_hash" text NOT NULL,
	"missing" boolean DEFAULT false NOT NULL,
	"created_by" text NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "l10n_units_frame_id_element_id_pk" PRIMARY KEY("frame_id","element_id")
);
--> statement-breakpoint
CREATE INDEX "l10n_shown_canvas" ON "l10n_shown" USING btree ("canvas_id");--> statement-breakpoint
CREATE INDEX "l10n_strings_canvas" ON "l10n_strings" USING btree ("canvas_id");--> statement-breakpoint
CREATE INDEX "l10n_units_canvas" ON "l10n_units" USING btree ("canvas_id");