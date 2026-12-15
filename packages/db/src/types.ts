// Hand-maintained Database type for the current public schema: every table,
// view and RPC the apps call. It is not generated. A migration that changes
// something the TypeScript code reads or calls updates this file in the same
// PR. Tables declare `Relationships: []`, so selects that embed a related
// table (`meetings(boards(...))`) need a cast at the call site.

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type MeetingStatus =
  | 'discovered'
  | 'pending'
  | 'extracting'
  | 'transcribing'
  | 'segmenting'
  | 'chaptering'
  | 'summarizing'
  | 'summarizing_inflight'
  | 'embedding'
  | 'embedding_inflight'
  | 'review'
  | 'published'
  | 'failed';

// meetings.source (CHECK meetings_source_check). ADR 0026.
type MeetingSource = 'youtube' | 'ths';

export interface Database {
  public: {
    Tables: {
      _scaffold_health: {
        Row: {
          id: string;
          message: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          message: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          message?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      publications: {
        Row: {
          id: string;
          slug: string;
          name: string;
          public_read: boolean;
          created_at: string;
        };
        Insert: {
          id?: string;
          slug: string;
          name: string;
          public_read?: boolean;
          created_at?: string;
        };
        Update: {
          id?: string;
          slug?: string;
          name?: string;
          public_read?: boolean;
          created_at?: string;
        };
        Relationships: [];
      };
      towns: {
        Row: {
          id: string;
          publication_id: string;
          slug: string;
          name: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          publication_id: string;
          slug: string;
          name: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          publication_id?: string;
          slug?: string;
          name?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      boards: {
        Row: {
          id: string;
          town_id: string;
          slug: string;
          name: string;
          created_at: string;
          youtube_channel_id: string | null;
          title_pattern: string | null;
          min_duration_seconds: number;
          uploads_playlist_id: string | null;
          ingest_since_days: number;
          auto_promote: boolean;
          ths_location_id: number | null;
        };
        Insert: {
          id?: string;
          town_id: string;
          slug: string;
          name: string;
          created_at?: string;
          youtube_channel_id?: string | null;
          title_pattern?: string | null;
          min_duration_seconds?: number;
          ingest_since_days?: number;
          auto_promote?: boolean;
          ths_location_id?: number | null;
        };
        Update: {
          id?: string;
          town_id?: string;
          slug?: string;
          name?: string;
          created_at?: string;
          youtube_channel_id?: string | null;
          title_pattern?: string | null;
          min_duration_seconds?: number;
          ingest_since_days?: number;
          auto_promote?: boolean;
          ths_location_id?: number | null;
        };
        Relationships: [];
      };
      meetings: {
        Row: {
          id: string;
          board_id: string;
          status: MeetingStatus;
          youtube_id: string | null;
          meeting_date: string | null;
          last_error: string | null;
          created_at: string;
          updated_at: string;
          transcript_url: string | null;
          audio_url: string | null;
          asr_transcript_id: string | null;
          duration_seconds: number | null;
          title: string | null;
          failed_at: string | null;
          summary: string | null;
          summary_generated_at: string | null;
          source: MeetingSource;
          ths_location_id: number | null;
          ths_stream_id: number | null;
          ths_hls_url: string | null;
          // Generated column (stored); never written.
          ths_page_url: string | null;
        };
        Insert: {
          id?: string;
          board_id: string;
          status?: MeetingStatus;
          youtube_id?: string | null;
          meeting_date?: string | null;
          last_error?: string | null;
          created_at?: string;
          updated_at?: string;
          transcript_url?: string | null;
          audio_url?: string | null;
          asr_transcript_id?: string | null;
          duration_seconds?: number | null;
          title?: string | null;
          failed_at?: string | null;
          summary?: string | null;
          summary_generated_at?: string | null;
          source?: MeetingSource;
          ths_location_id?: number | null;
          ths_stream_id?: number | null;
          ths_hls_url?: string | null;
        };
        Update: {
          id?: string;
          board_id?: string;
          status?: MeetingStatus;
          youtube_id?: string | null;
          meeting_date?: string | null;
          last_error?: string | null;
          created_at?: string;
          updated_at?: string;
          transcript_url?: string | null;
          audio_url?: string | null;
          asr_transcript_id?: string | null;
          duration_seconds?: number | null;
          title?: string | null;
          failed_at?: string | null;
          summary?: string | null;
          summary_generated_at?: string | null;
          source?: MeetingSource;
          ths_location_id?: number | null;
          ths_stream_id?: number | null;
          ths_hls_url?: string | null;
        };
        Relationships: [];
      };
      memberships: {
        Row: {
          id: string;
          user_id: string;
          publication_id: string;
          role: 'reader' | 'editor' | 'admin';
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          publication_id: string;
          role: 'reader' | 'editor' | 'admin';
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          publication_id?: string;
          role?: 'reader' | 'editor' | 'admin';
          created_at?: string;
        };
        Relationships: [];
      };
      invitations: {
        Row: {
          id: string;
          email: string;
          publication_id: string;
          role: 'reader' | 'editor' | 'admin';
          invited_by_user_id: string | null;
          created_at: string;
          expires_at: string;
          accepted_at: string | null;
          revoked_at: string | null;
        };
        Insert: {
          id?: string;
          email: string;
          publication_id: string;
          role: 'reader' | 'editor' | 'admin';
          invited_by_user_id?: string | null;
          created_at?: string;
          expires_at?: string;
          accepted_at?: string | null;
          revoked_at?: string | null;
        };
        Update: {
          id?: string;
          email?: string;
          publication_id?: string;
          role?: 'reader' | 'editor' | 'admin';
          invited_by_user_id?: string | null;
          created_at?: string;
          expires_at?: string;
          accepted_at?: string | null;
          revoked_at?: string | null;
        };
        Relationships: [];
      };
      segments: {
        Row: {
          id: string;
          meeting_id: string;
          sequence_order: number;
          marker_type: 'AGENDA_ITEM' | 'PUBLIC_COMMENT' | 'DISCUSSION' | 'VOTE' | 'PROCEDURE';
          title: string;
          description: string;
          start_time_seconds: number;
          end_time_seconds: number;
          transcript_excerpt: string;
          transcript_text: string | null;
          created_at: string;
          updated_at: string;
          embedding: string | null;
          search_tsv: string | null;
        };
        Insert: {
          id?: string;
          meeting_id: string;
          sequence_order: number;
          marker_type: 'AGENDA_ITEM' | 'PUBLIC_COMMENT' | 'DISCUSSION' | 'VOTE' | 'PROCEDURE';
          title: string;
          description: string;
          start_time_seconds: number;
          end_time_seconds: number;
          transcript_excerpt: string;
          transcript_text?: string | null;
          created_at?: string;
          updated_at?: string;
          embedding?: string | null;
        };
        Update: {
          id?: string;
          meeting_id?: string;
          sequence_order?: number;
          marker_type?: 'AGENDA_ITEM' | 'PUBLIC_COMMENT' | 'DISCUSSION' | 'VOTE' | 'PROCEDURE';
          title?: string;
          description?: string;
          start_time_seconds?: number;
          end_time_seconds?: number;
          transcript_excerpt?: string;
          transcript_text?: string | null;
          created_at?: string;
          updated_at?: string;
          embedding?: string | null;
        };
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      claim_pending_meeting_v2: {
        Args: Record<string, never>;
        Returns: {
          id: string;
          board_id: string;
          source: MeetingSource;
          youtube_id: string | null;
          ths_hls_url: string | null;
          ths_page_url: string | null;
          title: string | null;
          duration_seconds: number | null;
        }[];
      };
      auto_promote_for_board: {
        Args: { p_board_id: string };
        Returns: number;
      };
      claim_segmenting_meeting: {
        Args: Record<string, never>;
        Returns: {
          id: string;
          transcript_url: string | null;
          duration_seconds: number | null;
        }[];
      };
      complete_segmentation: {
        Args: { p_meeting_id: string; p_segments: Json };
        Returns: void;
      };
      claim_summarizing_meeting: {
        Args: Record<string, never>;
        Returns: {
          id: string;
          board_id: string;
          title: string | null;
          meeting_date: string | null;
          youtube_id: string | null;
        }[];
      };
      complete_summarization: {
        Args: { p_meeting_id: string; p_summary: string };
        Returns: void;
      };
      claim_embedding_meeting: {
        Args: Record<string, never>;
        Returns: {
          id: string;
          segments: Json;
        }[];
      };
      complete_embedding: {
        Args: { p_meeting_id: string; p_segment_embeddings: Json };
        Returns: void;
      };
      abandon_embedding_meeting: {
        Args: { p_meeting_id: string; p_error_text: string };
        Returns: void;
      };
      reap_stale_meetings: {
        Args: { p_inflight_minutes?: number; p_transcribing_hours?: number };
        Returns: number;
      };
      search_segments: {
        Args: {
          query_text: string;
          query_embedding: string;
          match_count: number;
          full_text_weight?: number;
          semantic_weight?: number;
          rrf_k?: number;
          p_town_slug?: string | null;
          p_board_slug?: string | null;
          p_date_from?: string | null;
          p_date_to?: string | null;
          p_marker_types?: string[] | null;
        };
        Returns: {
          segment_id: string;
          meeting_id: string;
          publication_slug: string;
          publication_name: string;
          town_slug: string;
          town_name: string;
          board_slug: string;
          board_name: string;
          meeting_title: string | null;
          meeting_date: string | null;
          segment_title: string;
          segment_description: string;
          marker_type: 'AGENDA_ITEM' | 'PUBLIC_COMMENT' | 'DISCUSSION' | 'VOTE' | 'PROCEDURE';
          transcript_excerpt: string;
          start_time_seconds: number;
          rrf_score: number;
        }[];
      };
      resolve_pending_invitations: {
        Args: Record<string, never>;
        Returns: number;
      };
      check_invite_conflicts: {
        Args: { p_email: string; p_publication_id: string };
        Returns: 'invitation_pending' | 'already_member' | 'existing_account' | 'ok';
      };
      cancel_invitation: {
        Args: { p_invitation_id: string };
        Returns:
          | { result: 'cancelled'; user_id: string | null; delete_account: boolean }
          | { result: 'already_signed_in' | 'not_found' };
      };
    };
    Enums: {
      meeting_status: MeetingStatus;
    };
    CompositeTypes: Record<string, never>;
  };
}
