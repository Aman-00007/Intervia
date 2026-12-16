export interface LanguageConfig {
  id: string;
  label: string;
  monaco: string;
  file: string;
  starter: (fnName?: string, kind?: "default" | "tree" | "list") => string;
}

const CPP_TREE_COMMENT = `/**\n * Definition for a binary tree node.\n * struct TreeNode {\n *     int val;\n *     TreeNode *left;\n *     TreeNode *right;\n *     TreeNode() : val(0), left(nullptr), right(nullptr) {}\n *     TreeNode(int x) : val(x), left(nullptr), right(nullptr) {}\n *     TreeNode(int x, TreeNode *left, TreeNode *right) : val(x), left(left), right(right) {}\n * };\n */\n`;
const CPP_LIST_COMMENT = `/**\n * Definition for singly-linked list.\n * struct ListNode {\n *     int val;\n *     ListNode *next;\n *     ListNode() : val(0), next(nullptr) {}\n *     ListNode(int x) : val(x), next(nullptr) {}\n *     ListNode(int x, ListNode *next) : val(x), next(next) {}\n * };\n */\n`;

export const WORKSPACE_LANGUAGES: LanguageConfig[] = [
  {
    id: "python",
    label: "Python 3.11",
    monaco: "python",
    file: "solution.py",
    starter: (fn = "solve") =>
      fn === "merge_intervals"
        ? `def merge_intervals(intervals: list[list[int]]) -> list[list[int]]:\n    # Write your solution here\n    pass\n`
        : `def ${fn}(data):\n    # Write your solution here\n    pass\n`,
  },
  {
    id: "javascript",
    label: "JavaScript (Node)",
    monaco: "javascript",
    file: "solution.js",
    starter: (fn = "solve") =>
      `/**\n * @param {any} input\n * @return {any}\n */\nfunction ${fn}(input) {\n  // Write your solution here\n  return null;\n}\n`,
  },
  {
    id: "typescript",
    label: "TypeScript",
    monaco: "typescript",
    file: "solution.ts",
    starter: (fn = "solve") =>
      `function ${fn}(input: any): any {\n  // Write your solution here\n  return null;\n}\n`,
  },
  {
    id: "cpp17",
    label: "C++ 17",
    monaco: "cpp",
    file: "solution.cpp",
    starter: (fn = "solve", kind = "default") =>
      kind === "tree"
        ? `${CPP_TREE_COMMENT}class Solution {\npublic:\n    TreeNode* ${fn}(TreeNode* root) {\n        // Write your solution here\n        return nullptr;\n    }\n};\n`
        : kind === "list"
          ? `${CPP_LIST_COMMENT}class Solution {\npublic:\n    ListNode* ${fn}(ListNode* head) {\n        // Write your solution here\n        return nullptr;\n    }\n};\n`
          : fn === "merge_intervals"
            ? `#include <vector>\nusing namespace std;\n\nvector<vector<int>> merge_intervals(vector<vector<int>> intervals) {\n    // Write your solution here\n    return {};\n}\n`
            : `#include <vector>\nusing namespace std;\n\nclass Solution {\npublic:\n    // Write ${fn} here\n};\n`,
  },
  {
    id: "cpp20",
    label: "C++ 20",
    monaco: "cpp",
    file: "solution.cpp",
    starter: (fn = "solve", kind = "default") =>
      kind === "tree"
        ? `${CPP_TREE_COMMENT}class Solution {\npublic:\n    TreeNode* ${fn}(TreeNode* root) {\n        // Write your solution here\n        return nullptr;\n    }\n};\n`
        : kind === "list"
          ? `${CPP_LIST_COMMENT}class Solution {\npublic:\n    ListNode* ${fn}(ListNode* head) {\n        // Write your solution here\n        return nullptr;\n    }\n};\n`
          : fn === "merge_intervals"
            ? `#include <vector>\nusing namespace std;\n\nvector<vector<int>> merge_intervals(vector<vector<int>> intervals) {\n    // Write your solution here\n    return {};\n}\n`
            : `#include <vector>\nusing namespace std;\n\nclass Solution {\npublic:\n    // Write ${fn} here\n};\n`,
  },
  {
    id: "cpp23",
    label: "C++ 23",
    monaco: "cpp",
    file: "solution.cpp",
    starter: (fn = "solve", kind = "default") =>
      kind === "tree"
        ? `${CPP_TREE_COMMENT}class Solution {\npublic:\n    TreeNode* ${fn}(TreeNode* root) {\n        // Write your solution here\n        return nullptr;\n    }\n};\n`
        : kind === "list"
          ? `${CPP_LIST_COMMENT}class Solution {\npublic:\n    ListNode* ${fn}(ListNode* head) {\n        // Write your solution here\n        return nullptr;\n    }\n};\n`
          : fn === "merge_intervals"
            ? `#include <vector>\nusing namespace std;\n\nvector<vector<int>> merge_intervals(vector<vector<int>> intervals) {\n    // Write your solution here\n    return {};\n}\n`
            : `#include <vector>\nusing namespace std;\n\nclass Solution {\npublic:\n    // Write ${fn} here\n};\n`,
  },
  {
    id: "c",
    label: "C (GCC 11)",
    monaco: "c",
    file: "solution.c",
    starter: () =>
      `#include <stdlib.h>\n\ntypedef struct {\n    int start;\n    int end;\n} Interval;\n\nint merge_intervals(Interval *intervals, int n, Interval *out) {\n    // Write your solution here\n    return 0;\n}\n`,
  },
  {
    id: "java",
    label: "Java 21",
    monaco: "java",
    file: "Solution.java",
    starter: (fn = "solve") =>
      `import java.util.*;\n\npublic class Solution {\n    public static int[][] ${fn}(int[][] intervals) {\n        // Write your solution here\n        return new int[0][0];\n    }\n}\n`,
  },
  {
    id: "go",
    label: "Go 1.22",
    monaco: "go",
    file: "solution.go",
    starter: (fn = "solve") =>
      `package main\n\nfunc ${fn}(intervals [][]int) [][]int {\n\t// Write your solution here\n\treturn [][]int{}\n}\n`,
  },
  {
    id: "rust",
    label: "Rust",
    monaco: "rust",
    file: "solution.rs",
    starter: (fn = "solve") =>
      `pub fn ${fn}(intervals: Vec<Vec<i32>>) -> Vec<Vec<i32>> {\n    // Write your solution here\n    vec![]\n}\n`,
  },
  {
    id: "csharp",
    label: "C# (.NET)",
    monaco: "csharp",
    file: "Solution.cs",
    starter: (fn = "solve") =>
      `using System;\n\npublic class Solution {\n    public static int[][] ${fn}(int[][] intervals) {\n        // Write your solution here\n        return Array.Empty<int[]>();\n    }\n}\n`,
  },
  {
    id: "ruby",
    label: "Ruby",
    monaco: "ruby",
    file: "solution.rb",
    starter: (fn = "solve") =>
      `def ${fn}(data)\n  # Write your solution here\n  []\nend\n`,
  },
  {
    id: "php",
    label: "PHP",
    monaco: "php",
    file: "solution.php",
    starter: (fn = "solve") =>
      `<?php\nfunction ${fn}($data) {\n    // Write your solution here\n    return [];\n}\n`,
  },
];

export function getLanguageConfig(id: string): LanguageConfig {
  return WORKSPACE_LANGUAGES.find((l) => l.id === id) || WORKSPACE_LANGUAGES[0];
}
